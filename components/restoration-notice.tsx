
import { t as uiText } from "@/lib/ui-language";
import { formatInstant } from "@/lib/dates";
export type RestorationInfo = { actorName: string; createdAt: string; adjustments: string[] };

export default function RestorationNotice({ info }: { info: RestorationInfo }) {
  const date = new Date(info.createdAt);
  return <section className="account-section" aria-label={uiText("Restoration source")}>
    <h3>{uiText("Restoring a deleted record")}</h3>
    <p className="footnote">{Number.isFinite(date.getTime())
      ? uiText("This snapshot was removed by {actor} on {date}. Review its details before saving it again. The new save will appear in activity under your account.", {actor:info.actorName||uiText("an earlier traveller"),date:formatInstant(date)})
      : uiText("This snapshot was removed by {actor}. Review its details before saving it again. The new save will appear in activity under your account.",{actor:info.actorName||uiText("an earlier traveller")})}</p>
    {info.adjustments.map((adjustment, index) => <p className="notification-status" key={index}>{uiText(adjustment)}</p>)}
  </section>;
}
