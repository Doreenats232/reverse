import { fileSource } from '../engine/source';
import { searchContents, type ContentHit } from '../engine/search';
import { ZipArchive } from '../engine/zip';

/** Runs content search off the UI thread (browser mode, where the APK is a File). */
const ctx = self as unknown as {
  postMessage: (m: unknown) => void;
  onmessage: ((ev: MessageEvent) => void) | null;
};

let stop = false;

ctx.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type: string; file?: File; query?: string };
  if (msg.type === 'cancel') {
    stop = true;
    return;
  }
  if (msg.type !== 'search' || !msg.file || !msg.query) return;
  stop = false;
  try {
    const archive = await ZipArchive.open(fileSource(msg.file));
    const hits: ContentHit[] = [];
    const total = await searchContents(archive, msg.query, {
      onHit: (hit) => {
        if (hits.length < 2000) hits.push(hit);
        ctx.postMessage({ type: 'hit', hit });
      },
      shouldStop: () => stop,
      onProgress: (done, t) => ctx.postMessage({ type: 'progress', done, total: t }),
      onError: (name, message) => ctx.postMessage({ type: 'warn', name, message }),
    });
    ctx.postMessage({ type: 'done', total });
  } catch (e) {
    ctx.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
