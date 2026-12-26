import { GoogleGenAI } from '@google/genai';

export const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);
export const MAX_BASE64_BYTES = 10 * 1024 * 1024; // ~7.5MB binary file
export const MAX_TEXT_CHARS = 30000;
export const GEMINI_MODEL = 'gemini-3.5-flash-lite';

export interface HttpJsonResponse {
  status(code: number): HttpJsonResponse;
  json(body: unknown): void;
}

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 30000,
    },
  });
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function handleGeminiError(err: unknown, res: HttpJsonResponse): void {
  const message = err instanceof Error ? err.message : String(err);
  const statusMatch = message.match(/\b(400|401|403|404|429|500|503)\b/);
  const statusCode = statusMatch ? Number(statusMatch[1]) : 500;

  if (statusCode === 403 || statusCode === 401 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message)) {
    res.status(403).json({
      error: 'API Key ของ Gemini ไม่ถูกต้องหรือไม่มีสิทธิ์ กรุณาตรวจสอบใน Environment Variables ของเซิร์ฟเวอร์',
    });
    return;
  }
  if (statusCode === 429 || /RESOURCE_EXHAUSTED/i.test(message)) {
    res.status(429).json({
      error: 'เกินโควต้าการใช้งาน Gemini API ชั่วคราว กรุณารอสักครู่หรือตรวจสอบแพ็กเกจ',
    });
    return;
  }
  res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 500).json({
    error: `เรียกใช้ Gemini API ไม่สำเร็จ: ${message}`,
  });
}

/**
 * Extract simulated PDF/image or invoice text into structured JSON with page evidence.
 * Unclear or missing values MUST be null (never guessed).
 */
export async function handleGeminiExtract(body: Record<string, unknown> | undefined, res: HttpJsonResponse): Promise<void> {
  try {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์',
      });
      return;
    }

    const { fileBase64, mimeType, documentText } = body ?? {};
    const hasFile = typeof fileBase64 === 'string' && fileBase64.trim().length > 0;
    const hasText = typeof documentText === 'string' && documentText.trim().length > 0;

    if (!hasFile && !hasText) {
      res.status(400).json({ error: 'กรุณาแนบไฟล์ภาพ/PDF หรือใส่ข้อความเอกสารจำลอง' });
      return;
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; mime_type: string; data: string }
      | { type: 'document'; mime_type: string; data: string }
    > = [];

    if (hasFile) {
      const cleanMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
      if (!ALLOWED_MIME_TYPES.has(cleanMime)) {
        res.status(400).json({
          error: 'รองรับเฉพาะไฟล์ PNG, JPEG, WEBP หรือ PDF เท่านั้น',
        });
        return;
      }
      const strippedBase64 = (fileBase64 as string).replace(/^data:[^;]+;base64,/, '').trim();
      if (strippedBase64.length > MAX_BASE64_BYTES) {
        res.status(400).json({ error: 'ไฟล์มีขนาดใหญ่เกินกำหนด (สูงสุด ~7.5MB)' });
        return;
      }
      if (cleanMime === 'application/pdf') {
        inputBlocks.push({
          type: 'document',
          mime_type: cleanMime,
          data: strippedBase64,
        });
      } else {
        inputBlocks.push({
          type: 'image',
          mime_type: cleanMime,
          data: strippedBase64,
        });
      }
    }

    const textPrompt = hasText
      ? `สกัดข้อมูลใบแจ้งหนี้จากเอกสารต่อไปนี้และส่งคืนเป็น JSON ตาม Schema เท่านั้น:\n\n${(documentText as string).slice(0, MAX_TEXT_CHARS)}`
      : 'สกัดข้อมูลใบแจ้งหนี้จากเอกสาร/ภาพที่แนบและส่งคืนเป็น JSON ตาม Schema เท่านั้น';

    inputBlocks.push({ type: 'text', text: textPrompt });

    const interaction = await ai.interactions.create({
      model: GEMINI_MODEL,
      store: false,
      system_instruction: [
        'คุณคือระบบอ่านและสกัดข้อมูลใบแจ้งหนี้ภาษาไทยและอังกฤษ (OCR & Structured Extraction)',
        'กติกาเหล็ก:',
        '1. ห้ามเดาข้อมูลที่ขาด เลือน ไม่ชัดเจน หรือขัดแย้ง ให้คืนค่า null และใส่ชื่อฟิลด์ลงใน unclear_fields',
        '2. ห้ามคำนวณยอดภาษี ส่วนลด หรือยอดรวมใหม่เอง ให้อ่านตามที่ปรากฏในเอกสารเท่านั้น หากไม่มีหรืออ่านไม่ออกให้คืนค่า null',
        '3. บันทึกหลักฐานหน้าเอกสาร (page) และข้อความอ้างอิงสั้นๆ (snippet) ใน evidence สำหรับแต่ละฟิลด์สำคัญ',
        '4. ส่งออกเฉพาะตัวเลขทศนิยมรูปแบบ string ไม่มีเครื่องหมายจุลภาค เช่น "1177.00" หรือ null',
      ].join('\n'),
      input: inputBlocks,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            vendor_id: { type: ['string', 'null'] },
            vendor_name: { type: ['string', 'null'] },
            invoice_no: { type: ['string', 'null'] },
            invoice_date: { type: ['string', 'null'] },
            lines: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  po_no: { type: ['string', 'null'] },
                  po_line_no: { type: ['integer', 'null'] },
                  item_code: { type: ['string', 'null'] },
                  unit: { type: ['string', 'null'] },
                  qty: { type: ['string', 'null'] },
                  unit_price: { type: ['string', 'null'] },
                  discount: { type: ['string', 'null'] },
                  tax: { type: ['string', 'null'] },
                  total: { type: ['string', 'null'] },
                  page: { type: ['integer', 'null'] },
                },
                required: ['po_no', 'po_line_no', 'item_code', 'unit', 'qty', 'unit_price', 'discount', 'tax', 'total', 'page'],
              },
            },
            evidence: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  field: { type: 'string' },
                  page: { type: ['integer', 'null'] },
                  snippet: { type: ['string', 'null'] },
                },
                required: ['field', 'page', 'snippet'],
              },
            },
            unclear_fields: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['vendor_id', 'vendor_name', 'invoice_no', 'invoice_date', 'lines', 'evidence', 'unclear_fields'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'Gemini ไม่สามารถส่งกลับผลลัพธ์ JSON ได้' });
      return;
    }

    const parsed = JSON.parse(rawText);
    res.json({ ...parsed, model_used: GEMINI_MODEL });
  } catch (err) {
    handleGeminiError(err, res);
  }
}

/**
 * Explain verification findings strictly from the deterministic rule engine output.
 * AI must NEVER recalculate totals or invent rules/numbers or authorize payment.
 */
export async function handleGeminiExplain(body: Record<string, unknown> | undefined, res: HttpJsonResponse): Promise<void> {
  try {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'ยังไม่ได้ตั้งค่า GEMINI_API_KEY บนเซิร์ฟเวอร์',
      });
      return;
    }

    const {
      invoice_no,
      vendor_id,
      vendor_name,
      status,
      failed_rules,
      findings,
      total_amount,
      data_version,
      policy_snapshot,
    } = body ?? {};

    if (!invoice_no || !status || !Array.isArray(findings)) {
      res.status(400).json({ error: 'ข้อมูลผลตรวจจาก Rule Engine ไม่ครบถ้วน' });
      return;
    }

    const rulePayload = JSON.stringify(
      {
        invoice_no,
        vendor_id,
        vendor_name,
        status,
        failed_rules: Array.isArray(failed_rules) ? failed_rules : [],
        findings,
        total_amount,
        data_version,
        policy_snapshot,
      },
      null,
      2
    );

    const interaction = await ai.interactions.create({
      model: GEMINI_MODEL,
      store: false,
      system_instruction: [
        'คุณคือผู้ช่วยอธิบายผลตรวจสอบใบแจ้งหนี้สำหรับเจ้าหน้าที่บัญชีจ่าย (ภาษาไทย)',
        'กติกาเหล็ก:',
        '1. อธิบายจากข้อมูล findings และ status ที่ได้รับจาก Deterministic Rule Engine เท่านั้น',
        '2. ห้ามคำนวณยอดเงินใหม่ ห้ามสมมติตัวเลขที่ไม่ได้ปรากฏในข้อมูล ห้ามเพิ่มกฎที่ไม่มีอยู่',
        '3. ระบุอย่างชัดเจนว่า AI ไม่มีสิทธิ์อนุมัติหรือสั่งจ่ายเงิน การตัดสินใจเป็นหน้าที่ของผู้มีอำนาจ',
        '4. ใช้ภาษาไทยกระชับ สุภาพ เป็นทางการ แบบมืออาชีพ',
      ].join('\n'),
      input: `อธิบายผลตรวจสอบใบแจ้งหนี้ต่อไปนี้เป็น JSON ตาม Schema:\n${rulePayload.slice(0, MAX_TEXT_CHARS)}`,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            summary_th: { type: 'string' },
            rule_explanations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  rule_code: { type: 'string' },
                  explanation_th: { type: 'string' },
                  recommended_human_action_th: { type: 'string' },
                },
                required: ['rule_code', 'explanation_th', 'recommended_human_action_th'],
              },
            },
            disclaimer_th: { type: 'string' },
          },
          required: ['summary_th', 'rule_explanations', 'disclaimer_th'],
        },
      },
    });

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'Gemini ไม่สามารถสร้างคำอธิบายได้' });
      return;
    }

    const parsed = JSON.parse(rawText);
    res.json({ ...parsed, model_used: GEMINI_MODEL });
  } catch (err) {
    handleGeminiError(err, res);
  }
}
