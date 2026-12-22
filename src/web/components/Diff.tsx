import { changesOf } from '../../shared/proposal-text';

/** What a change does: one line per field, before and after. */
export function Diff({ before, after }: { before: unknown; after: unknown }) {
  const changes = changesOf(before, after);
  if (changes.length === 0) return null;
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="text-left text-quiet">
          <th scope="col" className="w-1/4 py-1 pr-3 font-normal">
            Champ
          </th>
          {before ? (
            <th scope="col" className="py-1 pr-3 font-normal">
              Avant
            </th>
          ) : null}
          <th scope="col" className="py-1 font-normal">
            {before ? 'Après' : 'Valeur'}
          </th>
        </tr>
      </thead>
      <tbody>
        {changes.map((change) => (
          <tr key={change.name} className="border-t align-top">
            <th scope="row" className="py-1.5 pr-3 text-left font-normal">
              {change.label}
            </th>
            {before ? (
              <td className="py-1.5 pr-3 break-words text-quiet">{change.before}</td>
            ) : null}
            <td className="py-1.5 break-words">{change.after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
