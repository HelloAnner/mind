import { TranslateService } from "./base";

const translate: TranslateService["translate"] = async function (data) {
  const query = String(data.raw || "").trim();
  if (!query) {
    throw "Empty query";
  }

  const xhr = await Zotero.HTTP.request(
    "GET",
    `https://cn.bing.com/dict/search?q=${encodeURIComponent(query)}`,
    { responseType: "text" },
  );
  if (xhr?.status !== 200) {
    throw `Request error: ${xhr?.status}`;
  }

  const html = String(xhr.response || "");
  const doc = new DOMParser().parseFromString(html, "text/html");
  const mp3s = Array.from(
    doc.querySelectorAll(".hd_area .bigaud"),
  ) as Element[];
  const phoneticText = doc.querySelectorAll(".hd_area .b_primtxt");

  data.audio = mp3s
    .map((a: Element, i: number) => ({
      text: (phoneticText[i]?.textContent || "")
        .replace(/\u00a0|&nbsp;/g, " ")
        .trim(),
      url: "https://cn.bing.com" + (a.getAttribute("data-mp3link") ?? ""),
    }))
    .filter((item) => item.url && item.url !== "https://cn.bing.com");

  let tgt = "";
  const metaMatch = html.match(
    /<meta\s+name="description"\s+content="([^"]*)"\s*\/?>/i,
  );
  if (metaMatch?.[1]) {
    const parts = metaMatch[1]
      .split("，")
      .map((s) => s.trim())
      .filter(Boolean);
    const defParts: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (
        i === 0 &&
        (/^必应词典为您提供/.test(part) || part === "词典")
      ) {
        continue;
      }
      // Skip standalone phonetic segments like 美[...] / 英[...] regardless of whether 0, 1, or 2 exist
      if (/^(?:美|英|US|UK)\s*\[[^\]]*\]$/.test(part)) {
        continue;
      }
      if (part.indexOf("网络释义") > -1) {
        const lastSep = part.lastIndexOf("；");
        defParts.push(lastSep > -1 ? part.slice(0, lastSep).trim() : part);
      } else {
        defParts.push(part);
      }
    }
    tgt = defParts.filter(Boolean).join("\n").trim();
  }

  // Fallback to DOM definition list (.qdef ul li) when meta description has no definitions
  if (!tgt) {
    const items = Array.from(doc.querySelectorAll(".qdef ul li")) as Element[];
    const domLines: string[] = [];
    for (const li of items) {
      if (!li) continue;
      const pos = (li.querySelector(".pos")?.textContent || "").trim();
      const def = (li.querySelector(".def")?.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (def) {
        domLines.push(pos ? `${pos} ${def}` : def);
      }
    }
    tgt = domLines.join("\n").trim();
  }

  if (!tgt) {
    throw "No definition found";
  }
  data.result = tgt;
};

export const BingDict: TranslateService = {
  id: "bingdict",
  type: "word",

  translate,
};
