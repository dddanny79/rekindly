import { Fragment } from 'react';

/**
 * Text that may wrap after `@`, `.` and `/` (and only there, unless a single piece
 * is wider than the line): long e-mail addresses and web addresses read as
 * “northwind.example.com” / “jana@” instead of breaking in the middle of a word.
 * The text itself is unchanged (copying gives the plain value).
 */
export function BreakableText({ value }: { value: string }) {
  const parts = value.split(/(?<=[@./])/);
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <wbr />}
          {part}
        </Fragment>
      ))}
    </>
  );
}
