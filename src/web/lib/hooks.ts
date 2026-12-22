import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, api, queryString } from './api';
import { errorText, messageOf } from './format';

type Params = Parameters<typeof api.get>[1];

/** Reads an address of the API; the last request wins. A null path waits. */
export function useResource<T>(path: string | null, params: Params = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const turn = useRef(0);
  const search = queryString(params ?? {});

  const reload = useCallback(async (): Promise<void> => {
    if (path === null) return;
    turn.current += 1;
    const mine = turn.current;
    setLoading(true);
    try {
      const result = await api.get<T>(path, Object.fromEntries(new URLSearchParams(search)));
      if (mine !== turn.current) return;
      setData(result);
      setError(null);
    } catch (cause) {
      if (mine === turn.current) setError(messageOf(cause));
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  }, [path, search]);

  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload };
}

/** Runs one action at a time and keeps its error message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

type Values = Record<string, unknown>;

/** Replaces the text found at `rest` inside a value, for a list of objects. */
function blank(value: unknown, rest: string[]): unknown {
  const [head, ...tail] = rest;
  if (head === undefined) return '';
  if (Array.isArray(value)) {
    return value.map((item, index) => (String(index) === head ? blank(item, tail) : item));
  }
  if (value !== null && typeof value === 'object') {
    return { ...value, [head]: blank((value as Values)[head], tail) };
  }
  return value;
}

/**
 * State of a form. Names are the paths of the API ("version.expires_on"), so
 * an error of the server lands on its field. A field that holds a key is
 * emptied at once and never sent.
 */
export function useForm<T extends Values>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [suspected, setSuspected] = useState(false);
  const [notSecret, setNotSecret] = useState(false);
  const action = useAction();

  const set = <K extends keyof T>(name: K, value: T[K]) => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors(({ [name as string]: _, ...rest }) => rest);
  };

  const submit = (send: (extra: { acknowledge_not_secret?: true }) => Promise<unknown>) =>
    action.run(async () => {
      setErrors({});
      try {
        await send(notSecret ? { acknowledge_not_secret: true } : {});
      } catch (cause) {
        if (!(cause instanceof ApiClientError)) throw cause;
        const names = Object.keys(values);
        const found: Record<string, string> = {};
        for (const [field, codes] of Object.entries(cause.fields)) {
          const name =
            names.find((item) => field === item || field.startsWith(`${item}.`)) ??
            names.find((item) => item.endsWith(`.${field}`));
          if (!name) continue;
          found[name] = errorText(codes[0] ?? '') ?? 'Valeur refusée.';
          if (cause.code.startsWith('secret_')) {
            const rest = field.startsWith(`${name}.`)
              ? field.slice(name.length + 1).split('.')
              : [];
            setValues((current) => ({ ...current, [name]: blank(current[name], rest) }));
          }
        }
        if (cause.code === 'secret_suspected') setSuspected(true);
        setErrors(found);
        throw cause;
      }
    });

  return {
    values,
    set,
    setValues,
    errors,
    submit,
    busy: action.busy,
    error: action.error,
    suspected,
    notSecret,
    setNotSecret,
  };
}
export type Form<T extends Values> = ReturnType<typeof useForm<T>>;

/** `{ 'version.expires_on': 'x' }` becomes `{ version: { expires_on: 'x' } }`; empty text, null. */
export function toBody(values: Values): Values {
  const body: Values = {};
  for (const [path, value] of Object.entries(values)) {
    const keys = path.split('.');
    const last = keys.pop() as string;
    let target = body;
    for (const key of keys) {
      target[key] ??= {};
      target = target[key] as Values;
    }
    target[last] = value === '' ? null : value;
  }
  return body;
}

/** Every entry of a list, for selectors. */
export function useAll<T>(path: string) {
  const [items, setItems] = useState<T[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const all: T[] = [];
      for (let page = 1; ; page += 1) {
        const part = await api.get<{ items: T[]; total: number }>(path, { page, page_size: 100 });
        all.push(...part.items);
        if (part.items.length === 0 || all.length >= part.total) break;
      }
      setItems(all);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { items, error, reload };
}
