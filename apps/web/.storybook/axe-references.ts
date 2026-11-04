import axe from "axe-core";

/**
 * What axe leaves unsaid in a story: an id reference that names nothing on the page. axe finds
 * an `aria-labelledby` or `aria-describedby` whose ids none of the page's elements hold, and says
 * so as incomplete, not as a violation (its `noId` message), which addon-a11y lets pass; so the
 * preview's afterEach runs this on the story's page and throws on each such reference.
 */
export async function refuseBrokenReferences(root: Element): Promise<void> {
  const result = await axe.run(root, {
    runOnly: ["aria-valid-attr-value"],
    resultTypes: ["incomplete"],
  });
  const broken = result.incomplete.flatMap((rule) =>
    rule.nodes.flatMap((node) =>
      [...node.any, ...node.all, ...node.none]
        .filter((check) => (check.data as { messageKey?: string } | null)?.messageKey === "noId")
        .map((check) => `${node.html}: ${check.message}`),
    ),
  );
  if (broken.length > 0)
    throw new Error(`An id reference names nothing on the page:\n${broken.join("\n")}`);
}
