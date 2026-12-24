// Byggstenar för kiosken.
import { fargen, namnet, ORDERSTATUS_GAST } from '../../delad/ordlista.js';
export { Marke } from '../../delad/marke.jsx';

export const Bricka = ({ farg = '', children }) => <span className={`bricka ${farg}`}>{children}</span>;

export const Falt = ({ etikett, children }) => (
  <label className="falt">
    <span>{etikett}</span>
    {children}
  </label>
);

// Gästens ordlista bor i web/delad/ordlista.js tillsammans med personalens.
// Gästen i kön fick hela meningar medan fikvärden som skulle laga maten
// fick `tillagas` – samma nycklar, två publiker, ett ställe.
export { ORDERSTATUS_GAST, fargen, namnet, valen } from '../../delad/ordlista.js';
export const STATUSTEXT = Object.fromEntries(
  Object.keys(ORDERSTATUS_GAST).map((k) => [k, namnet(ORDERSTATUS_GAST, k)])
);
export const STATUSFARG = Object.fromEntries(
  Object.keys(ORDERSTATUS_GAST).map((k) => [k, fargen(ORDERSTATUS_GAST, k)])
);
