import type { ReportRecord } from "./shared";

/**
 * **Les rapports du matin**, tels qu'ils ont été figés.
 *
 * Les chiffres viennent du Pilotage au moment du passage ; la page ne recompte
 * rien. Pour creuser un nombre, le lien ouvre le Pilotage sur les mêmes jours.
 */
export function Reports({ reports }: { readonly reports: readonly ReportRecord[] }) {
  const [latest, ...older] = reports;
  return (
    <section data-reports className="space-y-3">
      <h2 className="text-[15px] font-semibold">Rapport quotidien</h2>
      {latest === undefined ? (
        <p data-reports-empty className="rounded-card border border-line bg-surface p-4 text-[13px] text-muted">
          Aucun rapport pour l&apos;instant. Allumé, l&apos;agent en écrit un chaque matin de semaine sur la veille.
        </p>
      ) : (
        <article data-report className="rounded-card border border-line bg-surface p-4">
          <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed">{latest.body}</pre>
          <a
            href={`/pilotage?periode=libre&du=${latest.fromDay}&au=${latest.toDay}`}
            className="mt-2 inline-flex min-h-11 items-center text-[13px] font-medium text-brand-d underline"
          >
            Ouvrir ces jours dans le Pilotage
          </a>
        </article>
      )}
      {older.length > 0 && (
        <details className="rounded-card border border-line bg-surface p-3 text-[13px]">
          <summary className="min-h-11 cursor-pointer content-center font-medium">Rapports précédents</summary>
          <div className="mt-2 space-y-3">
            {older.map((report) => (
              <pre key={report.id} className="whitespace-pre-wrap border-t border-line pt-2 font-sans text-muted">
                {report.body}
              </pre>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
