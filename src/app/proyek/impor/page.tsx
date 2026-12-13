import Link from 'next/link';
import { hakSaya } from '@/lib/hak-akses-server';
import { ImporProyekForm } from '@/components/impor-proyek-form';
import { Alert, Card, PageHeader, SectionTitle } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function ImporProyekPage() {
  const boleh = (await hakSaya()).has('proyek.impor');
  return (
    <>
      <PageHeader
        title="Impor proyek dari Excel"
        description="Proyek yang akan berjalan, satu sheet satu proyek, beserta itemnya. Semuanya masuk sebagai Draft lalu diajukan seperti biasa."
      />
      <p className="mb-4 text-sm">
        <Link href="/proyek" className="text-slate-600 hover:underline">← Kembali ke daftar proyek</Link>
      </p>
      {!boleh ? (
        <Alert tone="warning">
          User level Anda tidak punya hak &ldquo;Impor proyek dari Excel&rdquo;. Minta pengelola pengguna menambahkannya di
          Master Data › User Level.
        </Alert>
      ) : (
        <div className="space-y-6">
          <Card className="card-pad max-w-5xl">
            <SectionTitle hint="Daftar cabang dan COA di dalamnya diambil dari sistem saat ini, jadi unduh ulang bila COA bertambah.">
              1. Unduh template
            </SectionTitle>
            <a href="/proyek/impor/template" className="btn-secondary">Unduh template Excel</a>
            <p className="mt-2 text-xs text-slate-500">
              Isi sheet &ldquo;Proyek 1&rdquo;; salin sheet itu untuk proyek berikutnya. Untuk proyek yang ditanggung
              beberapa cabang, misalnya pembelian Management, pilih pembagian bersama di isian Cabang.
            </p>
          </Card>
          <Card className="card-pad max-w-5xl">
            <SectionTitle hint="Akun COA dicocokkan lewat kodenya. Tidak ada akun baru yang dibuat dari Excel.">
              2. Unggah berkas
            </SectionTitle>
            <ImporProyekForm />
          </Card>
        </div>
      )}
    </>
  );
}
