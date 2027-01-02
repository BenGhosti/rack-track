import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../../src/lib/markdown';

describe('assistant Markdown rendering', () => {
	it('renders common Markdown structures', () => {
		const html = renderMarkdown(
			'# Heading\n\nSome **bold** and `code`.\n\n- one\n- two\n\n1. first\n2. second\n\n> quoted'
		);
		expect(html).toContain('<h1>Heading</h1>');
		expect(html).toContain('<strong>bold</strong>');
		expect(html).toContain('<code>code</code>');
		expect(html).toContain('<ul>');
		expect(html).toContain('<ol>');
		expect(html).toContain('<blockquote>');
	});

	it('escapes raw HTML and remote images and opens safe links in a new tab', () => {
		const html = renderMarkdown(
			'<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n![tracker](https://example.com/pixel.png)\n\n[Example](https://example.com/path)'
		);
		expect(html).not.toContain('<script>');
		expect(html).not.toContain('<img');
		expect(html).toContain('&lt;script&gt;');
		expect(html).not.toContain('javascript:');
		expect(html).toContain('target="_blank"');
		expect(html).toContain('rel="noopener noreferrer"');
	});

	it('preserves line breaks and renders fenced code blocks', () => {
		const html = renderMarkdown('Line 1\nLine 2\n\n```json\n{"id": "ABC"}\n```');
		expect(html).toContain('Line 1<br>');
		expect(html).toContain('<pre><code class="language-json">');
	});
});
