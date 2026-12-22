import type { Harness } from './harness';

/** Uploads a file the way a browser does. */
export function sendFile(h: Harness, name: string, content: string | Buffer, acknowledge = false) {
  const boundary = 'x-blason-test';
  return h.app.inject({
    method: 'POST',
    url: '/api/v1/imports',
    headers: {
      host: '127.0.0.1:4327',
      origin: 'http://127.0.0.1:4327',
      'x-blason-request': '1',
      cookie: h.session(),
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="acknowledge_not_secret"\r\n\r\n${acknowledge}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      Buffer.from(content),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}
