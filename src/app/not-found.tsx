import Link from "next/link";

export default function NotFound() {
  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">Sohbet</span>
        <h1 className="gate__title">Sayfa bulunamadı</h1>
        <p className="muted">Aradığınız sayfa yok veya taşınmış olabilir.</p>
        <Link className="btn btn--primary btn--block" href="/chat">
          Sohbetlere dön
        </Link>
      </main>
    </div>
  );
}
