import { handleEdgeRequest } from '../lib/wa-inspector.js';

export const config = {
  runtime: 'edge',
  regions: ['lhr1']
};

export default async function handler(req) {
  return handleEdgeRequest(req, 'lhr1');
}
