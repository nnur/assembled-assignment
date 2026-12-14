// A table that scrolls inside its own box, with the header pinned above it. Used for the rules, events and alerts.
import { useLayoutEffect, useRef, useState, type Key, type ReactNode } from "react";

export type Column<Row> = { header: ReactNode; cell: (row: Row) => ReactNode };

/** Pixels from the bottom that still count as "at the bottom". */
const BOTTOM_SLACK_PX = 4;

/** Whether a scroll box is at (or within a few pixels of) its bottom. */
export function isAtBottom(box: { scrollTop: number; clientHeight: number; scrollHeight: number }): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= BOTTOM_SLACK_PX;
}

/**
 * The header is its own table above the scroll box, so the scrollbar starts below it and the header spans the full width.
 * The body sizes its columns from its content and a hidden copy of the header; the header then copies those widths.
 * With followNewRows, the table stays scrolled to the bottom as rows come in.
 * If the user scrolls up, it stays where they left it until they scroll back down.
 */
export function DataTable<Row>(props: {
  title?: ReactNode;
  columns: Column<Row>[];
  rows: Row[];
  rowKey?: (row: Row, index: number) => Key;
  emptyText: string;
  followNewRows?: boolean;
  onRowClick?: (row: Row) => void; // makes each row clickable
  className?: string;
}) {
  const { title, columns, rows, rowKey = (_, index) => index, emptyText, followNewRows = false, onRowClick, className = "" } = props;
  const scrollBox = useRef<HTMLDivElement>(null);
  const bodyTable = useRef<HTMLTableElement>(null);
  const following = useRef(true);
  const [columnWidths, setColumnWidths] = useState<number[]>([]);

  useLayoutEffect(() => {
    const box = scrollBox.current;
    if (followNewRows && box && following.current) box.scrollTop = box.scrollHeight;
  }, [rows, followNewRows]);

  // Copy the body's column widths to the header, now and whenever the body changes size.
  useLayoutEffect(() => {
    const table = bodyTable.current;
    if (!table) return;
    const measure = () => {
      const widths = [...(table.rows[0]?.cells ?? [])].map((cell) => cell.getBoundingClientRect().width);
      setColumnWidths((current) => (current.join() === widths.join() ? current : widths));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(table);
    return () => observer.disconnect();
  }, [rows]);

  const headerCells = columns.map((column, index) => <th key={index}>{column.header}</th>);

  return (
    <section className={`data-table ${className}`}>
      {title && <header>{title}</header>}
      {rows.length === 0 ? (
        <p>{emptyText}</p>
      ) : (
        <>
          <div className="data-table-head">
            <table>
              <colgroup>
                {/* The last column takes what is left, so the header also covers the scrollbar's strip. */}
                {columns.map((_, index) => (
                  <col key={index} style={{ width: index < columns.length - 1 ? columnWidths[index] : undefined }} />
                ))}
              </colgroup>
              <thead>
                <tr>{headerCells}</tr>
              </thead>
            </table>
          </div>
          <div
            ref={scrollBox}
            className="data-table-scroll"
            onScroll={(event) => (following.current = isAtBottom(event.currentTarget))}
          >
            <table ref={bodyTable}>
              {/* A hidden copy of the header, so each column is at least as wide as its heading. */}
              <thead className="data-table-sizer" aria-hidden>
                <tr>{headerCells}</tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr
                    key={rowKey(row, index)}
                    className={onRowClick ? "clickable" : undefined}
                    onClick={onRowClick && (() => onRowClick(row))}
                  >
                    {columns.map((column, columnIndex) => (
                      <td key={columnIndex}>{column.cell(row)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
