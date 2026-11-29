import Link from "next/link";
import { t } from "@/lib/i18n";

export default function NotFound() {
  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">{t.app.name}</span>
        <h1 className="gate__title">{t.notFound.title}</h1>
        <p className="muted">{t.notFound.body}</p>
        <Link className="btn btn--primary btn--block" href="/chat">
          {t.common.back}
        </Link>
      </main>
    </div>
  );
}
