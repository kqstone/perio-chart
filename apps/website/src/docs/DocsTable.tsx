import type { ReactNode } from 'react';

export function DocsTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: readonly string[];
  rows: ReadonlyArray<readonly ReactNode[]>;
}) {
  return (
    <div className="docs-table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table className="plugin-table docs-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, rIdx) => (
            <tr key={rIdx}>
              {cells.map((cell, cIdx) =>
                cIdx === 0 ? (
                  <th key={cIdx} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={cIdx}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
