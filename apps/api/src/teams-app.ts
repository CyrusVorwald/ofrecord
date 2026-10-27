import { crc32, deflateSync } from "node:zlib";
import type { TeamsApp } from "./profile.ts";

/**
 * The Teams app package an administrator uploads (ADR 0014, Boundary installs; docs/deployment-
 * profiles.md, Teams): a manifest, schema 1.19, with OfRecord's two personal tabs, My work and
 * Inbox, loading the deployment's own `/teams` page; Teams single sign-on for the app
 * (`webApplicationInfo`, its application ID URI on the deployment's host); the deployment's host as
 * its one valid domain; where the profile draws cards, the bot; and where it reads pasted Teams
 * links, resource-specific consent to the messages of the teams and chats that add the app. Two icons, drawn here, and
 * zipped as Teams takes it, so the deployment kit needs no other tool.
 */
export const TEAMS_TAB_PATH = "/teams";
export const TEAMS_APP_PATH = "/chat/teams/app.zip";

/** The manifest for a deployment at `publicUrl`. */
function teamsManifest(app: TeamsApp, publicUrl: string) {
  const origin = new URL(publicUrl).origin;
  const host = new URL(publicUrl).host;
  const tab = (entityId: string, name: string, view: string) => ({
    entityId,
    name,
    // Marked as Teams' own load, so a browser that opens the tab's address skips the sign-on wait (ET-12).
    contentUrl: `${origin}${TEAMS_TAB_PATH}?host=teams&view=${view}`,
    websiteUrl: `${origin}/${view}`,
    scopes: ["personal"],
  });
  return {
    $schema: "https://developer.microsoft.com/json-schemas/teams/v1.19/MicrosoftTeams.schema.json",
    manifestVersion: "1.19",
    // Raised so tenants take the tab's marked load (wave 7, ET-12; review N6).
    version: "1.0.1",
    id: app.appId,
    developer: {
      name: "OfRecord",
      websiteUrl: origin,
      privacyUrl: `${origin}/privacy`,
      termsOfUseUrl: `${origin}/terms`,
    },
    name: { short: "OfRecord", full: "OfRecord" },
    description: {
      short: "Approvals and reviews that need you, of record.",
      full: "Open what waits on you in OfRecord, decide on OfRecord's own page, and get notices of new work in Teams.",
    },
    icons: { color: "color.png", outline: "outline.png" },
    accentColor: "#FFFFFF",
    staticTabs: [tab("work", "My work", "work"), tab("inbox", "Inbox", "inbox")],
    ...(app.surface === "bot"
      ? {
          bots: [
            {
              botId: app.appId,
              // A team or group chat adds the app, and so grants its resource-specific consent,
              // only where the bot may be added there; it answers nothing posted there.
              scopes: app.readsMessages ? ["personal", "team", "groupChat"] : ["personal"],
              supportsFiles: false,
              isNotificationOnly: false,
            },
          ],
          // A case's address pasted on this host is previewed by the bot (wave 7, CMP-7): Teams
          // sends `composeExtension/queryLink`, and only a connected person who can read the case
          // sees its number, stage, and whom it waits on
          // (https://learn.microsoft.com/en-us/microsoftteams/platform/messaging-extensions/how-to/link-unfurling).
          composeExtensions: [
            {
              botId: app.appId,
              commands: [],
              messageHandlers: [{ type: "link", value: { domains: [host] } }],
            },
          ],
        }
      : {}),
    // Least privilege for a pasted Teams link (wave 6, slice K2): the messages of a team or chat
    // that added the app, read only, granted by its owner, never a tenant-wide permission, and its
    // members, so a link is read only for someone in it (static review SB-2)
    // (https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/rsc/resource-specific-consent).
    ...(app.readsMessages
      ? {
          authorization: {
            permissions: {
              resourceSpecific: [
                { name: "ChannelMessage.Read.Group", type: "Application" },
                { name: "ChatMessage.Read.Chat", type: "Application" },
                { name: "ChannelMember.Read.Group", type: "Application" },
                { name: "ChatMember.Read.Chat", type: "Application" },
              ],
            },
          },
        }
      : {}),
    permissions: ["identity"],
    validDomains: [host],
    webApplicationInfo: { id: app.appId, resource: `api://${host}/${app.appId}` },
  };
}

/** A square PNG of `size` pixels: a ring in `ring` on `fill` (RGBA), as Teams' icons ask. */
function ringIcon(size: number, ring: number[], fill: number[]): Buffer {
  const rows: Buffer[] = [];
  const centre = (size - 1) / 2;
  for (let y = 0; y < size; y += 1) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - centre, y - centre) / (size / 2);
      Buffer.from(d > 0.42 && d < 0.62 ? ring : fill).copy(row, 1 + x * 4);
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A zip of `files`, stored uncompressed, as any unzip and Teams' upload read it. */
function zip(files: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const sum = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(file.data.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(sum, 16);
    entry.writeUInt32LE(file.data.length, 20);
    entry.writeUInt32LE(file.data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, name, file.data);
    central.push(entry, name);
    offset += local.length + name.length + file.data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** The package: the manifest and its two icons, a 192 px colour one and a 32 px white outline. */
export function teamsAppPackage(app: TeamsApp, publicUrl: string): Buffer {
  return zip([
    {
      name: "manifest.json",
      data: Buffer.from(JSON.stringify(teamsManifest(app, publicUrl), null, 2)),
    },
    { name: "color.png", data: ringIcon(192, [255, 255, 255, 255], [24, 24, 27, 255]) },
    { name: "outline.png", data: ringIcon(32, [255, 255, 255, 255], [0, 0, 0, 0]) },
  ]);
}
