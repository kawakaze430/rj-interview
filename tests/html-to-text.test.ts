import assert from "node:assert/strict";
import test from "node:test";
import { htmlToText } from "../src/lib/html-to-text";

test("extracts main text in document order and decodes entities", () => {
  const html = "<title>Ignored</title><article>Fallback</article>" +
    "<main>A &amp; <b>B</b><main> C</main></main>";
  assert.equal(htmlToText(html), "A & B C");
});

test("ignores boilerplate and drops sections with no meaningful text", () => {
  const html = "<header>Header</header><main><nav>Nav</nav> </main>" +
    "<article>  Article   text<script>script words</script>" +
    "<footer>Footer</footer><template>Template</template></article>" +
    '<div role="main">Lower priority</div>';
  assert.equal(htmlToText(html), "Article text");
});

test("falls back to role and body and handles malformed HTML", () => {
  assert.equal(htmlToText('<header>Header</header><div role=main>Role <b>text'), "Role text");
  assert.equal(htmlToText("<noscript>Hidden</noscript><p>Body"), "Body");
  assert.equal(htmlToText("<svg><text>Drawing</text></svg><iframe>Frame</iframe>"), "");
});

test("keeps supplementary Unicode and adjacent entities in document order", () => {
  assert.equal(htmlToText("<main>設計 &#x1F4AC; <b>नमस्ते</b> &amp; café</main>"), "設計 💬 नमस्ते & café");
});
