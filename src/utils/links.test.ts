import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLinks } from "./links.ts";

test("buildLinks keeps plain image URLs and names unchanged", () => {
  const links = buildLinks("https://example.com/uploads/photo.jpg", "photo.jpg");

  assert.deepEqual(links, {
    url: "https://example.com/uploads/photo.jpg",
    html: '<img src="https://example.com/uploads/photo.jpg" alt="photo.jpg" width="100%" />',
    markdown: "![photo.jpg](https://example.com/uploads/photo.jpg)",
    bbcode: "[img]https://example.com/uploads/photo.jpg[/img]",
  });
});

test("buildLinks falls back to image when name is omitted", () => {
  const links = buildLinks("https://example.com/a.webp");

  assert.equal(links.html, '<img src="https://example.com/a.webp" alt="image" width="100%" />');
  assert.equal(links.markdown, "![image](https://example.com/a.webp)");
});

test("buildLinks escapes HTML attribute special characters in URL and alt text", () => {
  const rawUrl = "https://example.com/a?x=1&y=\"2\"'<>";
  const name = `a"b'c<d>e&f`;
  const links = buildLinks(rawUrl, name);

  assert.equal(links.url, rawUrl);
  assert.equal(
    links.html,
    '<img src="https://example.com/a?x=1&amp;y=&quot;2&quot;&#39;&lt;&gt;" alt="a&quot;b&#39;c&lt;d&gt;e&amp;f" width="100%" />',
  );
});

test("buildLinks escapes markdown alt brackets, backslashes, and newlines", () => {
  const links = buildLinks("https://example.com/pic.png", "foo\\bar[1](x)\r\nbaz\nqux\r!");

  assert.equal(links.markdown, "![foo\\\\bar\\[1\\](x) baz qux !](https://example.com/pic.png)");
});

test("buildLinks wraps markdown URLs containing parentheses, spaces, or angle brackets", () => {
  assert.equal(
    buildLinks("https://example.com/cat(1).png", "cat").markdown,
    "![cat](<https://example.com/cat(1).png>)",
  );
  assert.equal(
    buildLinks("https://example.com/a b<script>\n.png", "pic").markdown,
    "![pic](<https://example.com/a b%3Cscript%3E%0A.png>)",
  );
});
