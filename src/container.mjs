import { chmodSync, chownSync, statSync } from 'node:fs';

// Compose creates a missing bind directory as root. Run the application as
// its existing non-root owner, or hand a root-owned mount to the node user.
if (process.getuid() === 0) {
  const { uid, gid } = statSync('/data');
  if (uid === 0) {
    chmodSync('/data', 0o700);
    chownSync('/data', 1000, 1000);
  }
  process.setgroups([]);
  process.setgid(uid && gid ? gid : 1000);
  process.setuid(uid || 1000);
}

await import('./main.mjs');
