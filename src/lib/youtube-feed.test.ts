import { describe, expect, it } from "vitest";
import { channelIdFromPage, parseChannelFeed, parseChannelLink } from "./youtube-feed";

const CHANNEL = "UCabcdefghijklmnopqrstuv";

describe("parseChannelLink", () => {
  it("reads handle, channel, user and custom links", () => {
    expect(parseChannelLink("https://www.youtube.com/@lhs205")).toEqual({ kind: "page", path: "/@lhs205" });
    expect(parseChannelLink("https://youtube.com/@lhs205/streams")).toEqual({ kind: "page", path: "/@lhs205" });
    expect(parseChannelLink(`https://www.youtube.com/channel/${CHANNEL}`)).toEqual({ kind: "channel", channelId: CHANNEL });
    expect(parseChannelLink("https://www.youtube.com/user/lhsboard")).toEqual({ kind: "user", user: "lhsboard" });
    expect(parseChannelLink("https://www.youtube.com/c/LHSBoard")).toEqual({ kind: "page", path: "/c/LHSBoard" });
  });

  it("ignores links that are not a YouTube channel", () => {
    expect(parseChannelLink("")).toBeNull();
    expect(parseChannelLink(null)).toBeNull();
    expect(parseChannelLink("https://vimeo.com/district")).toBeNull();
    expect(parseChannelLink("https://drive.google.com/drive/folders/abc")).toBeNull();
    expect(parseChannelLink("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseChannelLink("https://youtube.com.evil.example/@x")).toBeNull();
    expect(parseChannelLink("https://www.youtube.com/channel/not-an-id")).toBeNull();
    expect(parseChannelLink("https://www.youtube.com/@a%2F..%2Fb")).toBeNull();
  });
});

describe("channelIdFromPage", () => {
  it("finds the id from the RSS link, canonical link or page data", () => {
    expect(channelIdFromPage(`<link rel="alternate" type="application/rss+xml" title="RSS" href="https://www.youtube.com/feeds/videos.xml?channel_id=${CHANNEL}">`)).toBe(CHANNEL);
    expect(channelIdFromPage(`<link rel="canonical" href="https://www.youtube.com/channel/${CHANNEL}">`)).toBe(CHANNEL);
    expect(channelIdFromPage(`{"externalId":"${CHANNEL}"}`)).toBe(CHANNEL);
    expect(channelIdFromPage("<html>consent page</html>")).toBeNull();
  });
});

describe("parseChannelFeed", () => {
  const entry = (id: string, title: string, published: string, href = `https://www.youtube.com/watch?v=${id}`) => `
  <entry>
    <id>yt:video:${id}</id>
    <yt:videoId>${id}</yt:videoId>
    <yt:channelId>${CHANNEL}</yt:channelId>
    <title>${title}</title>
    <link rel="alternate" href="${href}"/>
    <published>${published}</published>
  </entry>`;

  it("returns videos newest first, decoding titles and skipping shorts", () => {
    const xml = `<?xml version="1.0"?><feed>
      <title>District 205</title>
      ${entry("aaaaaaaaaaa", "Board Meeting &amp; Hearing &#8211; Sept 8", "2026-09-08T23:00:00+00:00")}
      ${entry("sssssssssss", "Homecoming!", "2026-09-25T15:00:00+00:00", "https://www.youtube.com/shorts/sssssssssss")}
      ${entry("bbbbbbbbbbb", "Board Meeting Sept 22", "2026-09-22T23:00:00+00:00")}
    </feed>`;
    const videos = parseChannelFeed(xml);
    expect(videos.map((v) => v.id)).toEqual(["bbbbbbbbbbb", "aaaaaaaaaaa"]);
    expect(videos[1].title).toBe("Board Meeting & Hearing – Sept 8");
    expect(videos[0].url).toBe("https://www.youtube.com/watch?v=bbbbbbbbbbb");
  });

  it("returns nothing for an empty or broken feed", () => {
    expect(parseChannelFeed("")).toEqual([]);
    expect(parseChannelFeed("<html>404</html>")).toEqual([]);
  });
});
