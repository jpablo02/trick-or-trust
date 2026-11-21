// Pure path string operations (no file system, no process state). Kept at the package edge so
// that `core/` and `policy/` import no `node:*` module (Requirement 22.4).
export { posix, win32 } from 'node:path';
