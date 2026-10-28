import { api } from "./api.ts";
import { marker, test } from "./fixtures.ts";

/**
 * The administrator signed in, and a project of the test's own with a Vendor object holding
 * `attributes`, made through the API, for an import spec; `run` marks what the test makes.
 */
export async function vendorProject(
  signedIn: (username: string) => Promise<{ ctx: Parameters<typeof api>[0] }>,
  name: string,
  attributes: Record<string, unknown>[],
) {
  test.setTimeout(120_000);
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const project = await calls.post<{ id: string; slug: string }>("/api/v1/projects", {
    name: `${name} ${run}`,
  });
  const vendor = await calls.post<{ id: string }>("/api/v1/objects", {
    project_id: project.id,
    name: "Vendor",
    plural_name: "Vendors",
    slug: "vendor",
  });
  for (const attribute of attributes)
    await calls.post("/api/v1/attributes", { object_id: vendor.id, ...attribute });
  return { admin, project, run, vendorId: vendor.id, calls };
}
