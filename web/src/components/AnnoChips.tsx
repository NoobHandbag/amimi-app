import { anniCe } from '../lib/helpers';

// Cambio anno (B18a, 08-12): anno prima e anno in corso, stesso segmented degli altri filtri del CE. Da gennaio 2027 e'
// l'unico modo di rivedere dicembre 2026 e il totale del 2026 dall'app.
export default function AnnoChips({ anno, setAnno }: { anno: number; setAnno: (a: number) => void }) {
  return (
    <div className="ds-seg" role="group" aria-label="Anno">
      {anniCe().map((a) => (
        <button key={a} type="button" className={a === anno ? 'on' : ''} onClick={() => setAnno(a)}>{a}</button>
      ))}
    </div>
  );
}
