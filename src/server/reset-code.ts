import { AuthStore } from './auth/store';
import { defaultDataDir } from './config';

// Forgotten code: run on the machine that holds the data, with BLASON stopped
// or running. Sessions are closed; API tokens and the registry are kept.
const store = AuthStore.open(defaultDataDir(process.env));
store.clearLocalCode();
store.close();
process.stdout.write('Local code removed: open BLASON to choose a new one.\n');
