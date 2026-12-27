import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from "parse5";

const OMIT = new Set([
  "script", "style", "noscript", "svg", "img", "video", "audio",
  "iframe", "nav", "footer", "header", "template",
]);

const MAIN = 1;
const ARTICLE = 2;
const ROLE_MAIN = 4;
const BODY = 8;

export function htmlToText(html: string): string {
  const document = parse(html);
  const stack: Array<{ node: DefaultTreeAdapterTypes.Node; sections: number }> = [
    { node: document, sections: 0 },
  ];
  const main: string[] = [];
  const article: string[] = [];
  const roleMain: string[] = [];
  const body: string[] = [];

  while (stack.length > 0) {
    const entry = stack.pop()!;
    const { node } = entry;
    let { sections } = entry;

    if (defaultTreeAdapter.isElementNode(node)) {
      const tag = node.tagName;
      if (OMIT.has(tag)) continue;
      if (tag === "body") sections |= BODY;
      if (sections & BODY) {
        if (tag === "main") sections |= MAIN;
        if (tag === "article") sections |= ARTICLE;
        if (node.attrs.some(({ name, value }) => name === "role" && value === "main")) {
          sections |= ROLE_MAIN;
        }
      }
    }

    if (defaultTreeAdapter.isTextNode(node)) {
      if (sections & MAIN) main.push(node.value);
      if (sections & ARTICLE) article.push(node.value);
      if (sections & ROLE_MAIN) roleMain.push(node.value);
      if (sections & BODY) body.push(node.value);
    } else if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        stack.push({ node: node.childNodes[i], sections });
      }
    }
  }

  for (const section of [main, article, roleMain, body]) {
    const text = section.join("").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (text) return text;
  }

  return "";
}
