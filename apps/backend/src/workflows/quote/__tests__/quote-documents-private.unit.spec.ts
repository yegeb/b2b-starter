import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Quote documents stay private (CMPE 48A task Q3).
 *
 * The PDF function writes the documents to a private bucket, and only the
 * API reads them and sends the bytes to an authorized caller. No code path
 * of the quote documents may make an object public or give out a direct
 * object URL. This test reads the source of each such path and fails for a
 * Cloud Storage feature that does that. The functions emulator suite also
 * checks the ACL of each object that the function writes.
 */

const repo = join(__dirname, "..", "..", "..", "..", "..", "..");

/** The source files and folders of the quote document code paths. */
const QUOTE_DOCUMENT_PATHS = [
  "apps/functions/src/quote-document",
  "apps/functions/src/shared/cloud-storage.ts",
  "apps/backend/src/modules/quote",
  "apps/backend/src/api/utils/quote-document.ts",
  "apps/backend/src/api/store/quotes",
  "apps/backend/src/api/admin/quotes",
  "apps/backend/src/utils/cloud-storage.ts",
];

/** Cloud Storage features that make an object public or give out its URL. */
const PUBLIC_ACCESS = [
  /getSignedUrl/,
  /getSignedPolicy/,
  /SignedPostPolicy/,
  /makePublic/,
  /publicUrl/,
  /predefinedAcl/,
  /predefinedDefaultObjectAcl/,
  /\.acl\b/,
  /allUsers/,
  /allAuthenticatedUsers/,
  /public:\s*true/,
  /storage\.googleapis\.com\/(?!storage\/v1)/,
  /storage\.cloud\.google\.com/,
  /X-Goog-Signature/i,
];

const isTest = (file: string) =>
  /\.(test|spec)\.[cm]?[jt]s$/.test(file) || file.includes("__tests__");

const sourceFiles = (path: string): string[] => {
  const absolute = join(repo, path);
  if (statSync(absolute).isFile()) {
    return [absolute];
  }
  return (readdirSync(absolute, { recursive: true }) as string[])
    .map((name) => join(absolute, name))
    .filter((file) => statSync(file).isFile() && /\.[cm]?[jt]s$/.test(file))
    .filter((file) => !isTest(file) && !file.includes("/migrations/"));
};

describe("the quote document code paths", () => {
  const files = QUOTE_DOCUMENT_PATHS.flatMap(sourceFiles);

  it("include the writer, the reader and the routes", () => {
    const names = files.map((file) => relative(repo, file));
    expect(names).toEqual(
      expect.arrayContaining([
        "apps/functions/src/quote-document/documents.ts",
        "apps/functions/src/shared/cloud-storage.ts",
        "apps/backend/src/modules/quote/documents.ts",
        "apps/backend/src/api/utils/quote-document.ts",
        "apps/backend/src/api/store/quotes/[id]/document/file/route.ts",
        "apps/backend/src/api/admin/quotes/[id]/document/file/route.ts",
        "apps/backend/src/utils/cloud-storage.ts",
      ])
    );
  });

  it("make no object public and give out no signed or public URL", () => {
    const found = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          PUBLIC_ACCESS.filter((pattern) => pattern.test(line)).map(
            (pattern) => `${relative(repo, file)}:${index + 1} ${pattern}`
          )
        )
    );
    expect(found).toEqual([]);
  });
});
