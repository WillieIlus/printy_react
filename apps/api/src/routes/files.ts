import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';
import { get } from '../db/index.js';
import { notFound } from '../lib/errors.js';
import { requireUser } from './helpers.js';
import { artworkForDownload } from '../services/artwork.js';

export async function registerFileRoutes(app: FastifyInstance, context: AppContext): Promise<void> {
  const { db, config } = context;

  /**
   * The only way to read artwork. Relationship-scoped, streamed with a download disposition,
   * and never served from a static path. Printers can only open approved files.
   */
  app.get('/api/files/:fileId/download', async (request, reply) => {
    const user = requireUser(request);
    const { fileId } = request.params as { fileId: string };
    const file = artworkForDownload(db, config.mediaDir, { fileId, user });
    const safeName = file.filename.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'artwork';
    reply.header('content-type', file.mime);
    reply.header('content-disposition', `attachment; filename="${safeName}"`);
    reply.header('cache-control', 'private, no-store');
    return reply.send(file.buffer);
  });

  app.get('/api/files/:fileId', async (request) => {
    const user = requireUser(request);
    const { fileId } = request.params as { fileId: string };
    const row = get<Record<string, string | number>>(db, 'SELECT id, order_id FROM artwork_files WHERE id = ?', [fileId]);
    if (!row) throw notFound('File not found');
    // Metadata goes through the same authorisation as the download.
    const file = artworkForDownload(db, config.mediaDir, { fileId, user });
    return { id: fileId, filename: file.filename, mime: file.mime, download_path: `/api/files/${fileId}/download` };
  });
}
