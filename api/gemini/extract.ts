import { handleGeminiExtract, HttpJsonResponse } from '../../server/geminiService';

interface ServerlessReq {
  method?: string;
  body?: Record<string, unknown>;
}

export default async function handler(req: ServerlessReq, res: HttpJsonResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }
  await handleGeminiExtract(req.body, res);
}
