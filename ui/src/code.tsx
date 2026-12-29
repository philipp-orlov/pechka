import { useState } from 'react';

export function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button type="button" className="copy" onClick={copy}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** A source file, highlighted when the site was built. */
export function Source({ file, code }: { file: string; code: { text: string; html: string } }) {
  return (
    <figure className="source">
      <figcaption>
        <span>{file}</span>
        <Copy text={code.text} />
      </figcaption>
      <div dangerouslySetInnerHTML={{ __html: code.html }} />
    </figure>
  );
}

/** Commands and what they print. A line that starts with "$ " is a command. */
export function Terminal({ text, label = 'Terminal' }: { text: string; label?: string }) {
  return (
    <pre className="terminal" tabIndex={0} aria-label={label}>
      {text.split('\n').map((line, i) =>
        line.startsWith('$ ') ? (
          <span key={i} className="command">
            {line.slice(2)}
            {'\n'}
          </span>
        ) : (
          line + '\n'
        ),
      )}
    </pre>
  );
}

/** A text with its `code` between backticks. */
export function Words({ text }: { text: string }) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
