import { jsx, Fragment, type FC } from 'hono/jsx';
import { bidiRuns } from '../bidi';

/**
 * A text with the Latin names inside a right-to-left sentence isolated, so punctuation and numbers stay with
 * the right word. Written without JSX syntax so a test can render it.
 */
export const Mixed: FC<{ text: string; lang: string }> = ({ text, lang }) =>
  jsx(Fragment, {}, ...bidiRuns(text, lang).map((run) => (run.latin ? jsx('bdi', { dir: 'ltr' }, run.text) : run.text)));
