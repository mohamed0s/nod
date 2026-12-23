import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const builtFile = /^\/(assets\/[\w-][\w.-]*)(?:\?|$)/;

export async function registerWebApp(app: FastifyInstance, root: string) {
  await app.register(fastifyStatic, { root, index: 'index.html', wildcard: false });
  app.setNotFoundHandler((request, reply) =>
    request.url.startsWith('/api/')
      ? reply.code(404).send({ error: 'Route not found.' })
      : reply.sendFile(builtFile.exec(request.url)?.[1] ?? 'index.html'),
  );
}
