import * as path from "path";

/**
 * Turn a path an agent wrote (absolute, relative to its working directory, or relative to the vault)
 * into a vault-relative path, if it points inside the vault and `exists` says the file is there.
 * Tolerates `file://`, `<...>`, quotes, trailing punctuation and `:line[:col]` suffixes.
 */
export function resolveVaultPath(
  raw: string,
  vault: string,
  cwd: string,
  exists: (vaultRelative: string) => boolean,
): string | null {
  let p = raw.trim();
  if (!p || p.length > 500 || /^[a-z][a-z0-9+.-]*:\/\//i.test(p.replace(/^file:\/\//i, ""))) return null;
  p = p.replace(/^file:\/\//i, "");
  for (let prev = ""; prev !== p; ) {
    prev = p;
    p = p.replace(/^[<"'`(]+|[>"'`)]+$/g, "").replace(/[.,;:!?]+$/, "");
    p = p.replace(/(\.[A-Za-z0-9]+)(?::\d+){1,2}$/, "$1");
  }
  try {
    p = decodeURI(p);
  } catch {
    /* keep as is */
  }
  p = p.replace(/^~(?=\/)/, process.env.HOME ?? "~");
  if (!p || p.includes("\n")) return null;

  const root = vault.replace(/\/+$/, "");
  const inVault = (abs: string): string | null => {
    const n = path.normalize(abs);
    if (!n.startsWith(root + "/")) return null;
    const rel = n.slice(root.length + 1);
    return rel && exists(rel) ? rel : null;
  };
  if (path.isAbsolute(p)) return inVault(p);
  return inVault(path.resolve(cwd || root, p)) ?? inVault(path.resolve(root, p));
}

/** Candidate file paths inside free text: a path-like token with at least one slash and a file extension. */
export const PATH_IN_TEXT = /(?:~|\.{1,2})?\/?(?:[\w@%+=.,-]+\/)+[\w@%+=.,-]*\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?/g;
