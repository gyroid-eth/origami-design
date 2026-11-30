import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDocumentHost } from "../webdemo/store/document_store.mjs";

async function fakeLockf(root, name, source) {
  const path = join(root, name);
  await writeFile(path, `#!/bin/sh\n${source}\n`, { mode: 0o700 });
  await chmod(path, 0o700);
  return path;
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), "origami-writer-lock-errors-"));
  try {
    const unavailable = await fakeLockf(root, "lockf-unavailable", 'echo "sandbox denied lockf" >&2; exit 71');
    await assert.rejects(
      openDocumentHost({ storeDir: join(root, "unavailable-store"), lockfPath: unavailable }),
      (error) => {
        assert.equal(error.code, "writer_lock_unavailable");
        assert.notEqual(error.code, "writer_lock_held");
        assert.equal(error.status, 503);
        assert.equal(error.exitCode, 71);
        assert.equal(error.lockfPath, unavailable);
        assert.match(error.stderr, /sandbox denied lockf/);
        return true;
      },
    );

    const missing = join(root, "missing-lockf");
    await assert.rejects(
      openDocumentHost({ storeDir: join(root, "missing-store"), lockfPath: missing }),
      (error) => {
        assert.equal(error.code, "writer_lock_unavailable");
        assert.notEqual(error.code, "writer_lock_held");
        assert.equal(error.status, 503);
        assert.equal(error.spawnCode, "ENOENT");
        assert.equal(error.lockfPath, missing);
        return true;
      },
    );

    const contended = await fakeLockf(root, "lockf-contended", 'echo "already locked" >&2; exit 75');
    await assert.rejects(
      openDocumentHost({ storeDir: join(root, "contended-store"), lockfPath: contended }),
      (error) => {
        assert.equal(error.code, "writer_lock_held");
        assert.equal(error.status, 423);
        assert.equal(error.exitCode, 75);
        assert.match(error.stderr, /already locked/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await main();
console.log("test_document_store_writer_lock.mjs: ok");
