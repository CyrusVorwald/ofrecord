/**
 * `pnpm zizmor`: the GitHub Actions workflows and actions under `.github`, audited by zizmor
 * (https://github.com/zizmorcore/zizmor) at a pinned release, a Rust binary fetched and checked by
 * tools/lib/pinned-binary.ts: every `uses` pinned to a full commit SHA, no checkout that leaves
 * its credentials on disk, no template expanded into a script, and the rest of its audits. Offline,
 * so it reads only the files and needs no GitHub token. Any finding fails, as zizmor's own exit
 * status says.
 */
import { spawnSync } from "node:child_process";
import { type PinnedBinary, withBinary } from "./lib/pinned-binary.ts";

const VERSION = "1.30.1";

/** The release's archives, each SHA-256 the digest GitHub lists for the asset. */
const ZIZMOR: PinnedBinary = {
  name: "zizmor",
  version: VERSION,
  releaseUrl: `https://github.com/zizmorcore/zizmor/releases/download/v${VERSION}`,
  binary: "zizmor",
  archives: {
    "darwin-arm64": {
      file: "zizmor-aarch64-apple-darwin.tar.gz",
      sha256: "e28d22b087f9ebb8d99da6e740d348c930f559961c7c3f12badda54f882195a2",
    },
    "darwin-x64": {
      file: "zizmor-x86_64-apple-darwin.tar.gz",
      sha256: "10e6b18b11ea07e515a16f0f0518c7b07527bc9977c1fd5698181ce7f3554202",
    },
    "linux-x64": {
      file: "zizmor-x86_64-unknown-linux-gnu.tar.gz",
      sha256: "e65324f4430c2717591937edcec90ccbefaf14c174f8ec9415e03ca875b46e1a",
    },
    "linux-arm64": {
      file: "zizmor-aarch64-unknown-linux-gnu.tar.gz",
      sha256: "7ff1dce33bdd18fd2a4affe63bdd47efcccca97b2cec1c1863ec26e9e2647540",
    },
  },
};

const status = await withBinary(
  ZIZMOR,
  (zizmor) =>
    spawnSync(zizmor, ["--offline", "--no-progress", ".github"], { stdio: "inherit" }).status,
);
process.exit(status ?? 1);
