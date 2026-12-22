import { Link, useLocation, useSearchParams } from 'react-router-dom';

/** Views of one screen, held in the address (`?vue=`). */
export function Tabs({ tabs }: { tabs: [value: string, label: string][] }) {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const current = params.get('vue') ?? '';
  return (
    <nav aria-label="Vues" className="flex gap-1 border-b">
      {tabs.map(([value, label]) => (
        <Link
          key={value}
          to={value ? `${pathname}?vue=${value}` : pathname}
          aria-current={current === value ? 'page' : undefined}
          className="-mb-px border-b-2 border-transparent px-4 py-2 text-quiet hover:text-brand aria-[current=page]:border-brand aria-[current=page]:text-brand"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
