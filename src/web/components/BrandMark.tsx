/** A shield in two halves: the key in service, and the one that will replace it. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={className}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinejoin="round"
    >
      <path d="M8 1.5h5.5V8c0 3-2.2 5.2-5.5 6.5" />
      <path d="M8 1.5H2.5V8c0 3 2.2 5.2 5.5 6.5z" fill="currentColor" />
    </svg>
  );
}
