import { handleEdgeRequest } from '../lib/wa-inspector.js';

export const config = {
  runtime: 'edge',
  regions: ['fra1']
};

export default async function handler(req) {
  return handleEdgeRequest(req, 'fra1');
}
