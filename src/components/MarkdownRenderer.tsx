import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownRendererProps {
  content: string;
}

class MarkdownFallbackBoundary extends React.Component<
  { content: string; children: React.ReactNode },
  { failed: boolean }
> {
  constructor(props: { content: string; children: React.ReactNode }) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidUpdate(prevProps: { content: string }) {
    if (prevProps.content !== this.props.content && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800 dark:text-slate-200 break-words">
          {this.props.content}
        </div>
      );
    }
    return this.props.children;
  }
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  return (
    <MarkdownFallbackBoundary content={content}>
      <div className="space-y-3 text-sm leading-relaxed text-slate-800 dark:text-slate-200 break-words">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h1: ({ children }) => (
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100 mt-4 mb-2 first:mt-0">
                {children}
              </h1>
            ),
            h2: ({ children }) => (
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-4 mb-1.5 first:mt-0">
                {children}
              </h2>
            ),
            h3: ({ children }) => (
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-3 mb-1 first:mt-0">
                {children}
              </h3>
            ),
            p: ({ children }) => <p className="leading-relaxed">{children}</p>,
            ul: ({ children }) => (
              <ul className="list-disc pl-5 space-y-1.5">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="list-decimal pl-5 space-y-1.5">{children}</ol>
            ),
            li: ({ children }) => <li className="leading-relaxed">{children}</li>,
            strong: ({ children }) => (
              <strong className="font-semibold text-slate-900 dark:text-white">{children}</strong>
            ),
            blockquote: ({ children }) => (
              <blockquote className="pl-3.5 py-1 my-2 border-l-2 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 italic">
                {children}
              </blockquote>
            ),
            code: ({ className, children }) => {
              const isBlock = Boolean(className);
              if (isBlock) {
                return (
                  <code className="block p-3.5 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-800 dark:text-slate-200 overflow-x-auto">
                    {children}
                  </code>
                );
              }
              return (
                <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-xs text-blue-700 dark:text-blue-300">
                  {children}
                </code>
              );
            },
            pre: ({ children }) => <div className="my-2">{children}</div>,
            table: ({ children }) => (
              <div className="my-3 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left border-collapse text-xs">{children}</table>
              </div>
            ),
            thead: ({ children }) => (
              <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 font-semibold">
                {children}
              </thead>
            ),
            th: ({ children }) => (
              <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 whitespace-nowrap">
                {children}
              </th>
            ),
            td: ({ children }) => (
              <td className="px-3 py-2 border-b border-slate-100 dark:border-slate-800/60 align-top">
                {children}
              </td>
            ),
            a: ({ href, children }) => {
              const safeHref =
                typeof href === 'string' && /^(https?:|mailto:|#)/i.test(href.trim())
                  ? href.trim()
                  : undefined;
              if (!safeHref) {
                return <span className="underline text-slate-600 dark:text-slate-300">{children}</span>;
              }
              return (
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 dark:text-blue-400 underline hover:opacity-80"
                >
                  {children}
                </a>
              );
            },
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    </MarkdownFallbackBoundary>
  );
}
