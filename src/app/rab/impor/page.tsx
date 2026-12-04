import Link from 'next/link';
import { hakSaya } from '@/lib/hak-akses-server';
import { ImporRabForm } from '@/components/impor-rab-form';
import { Alert, Card, PageHeader, SectionTitle } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function ImporRabPage() {
  const boleh = (await hakSaya()).has('rab.impor');
  return (
    <>
      <PageHeader
        title="Impor RAB dari Excel"
        description="RAB Purchasing per cabang dari template Excel bulanan, beserta tanggal rencana dan realisasinya. Semuanya masuk sebagai draf."
      />
      <p className="mb-4 text-sm">
        <Link href="/rab" className="text-slate-600 hover:underline">← Kembali ke Input RAB</Link>
      </p>
      {!boleh ? (
        <Alert tone="warning">
          User level Anda tidak punya hak &ldquo;Impor RAB dari Excel&rdquo;. Minta pengelola pengguna menambahkannya di
          Master Data › User Level.
        </Alert>
      ) : (
        <Card className="card-pad max-w-5xl">
          <SectionTitle hint="Barang dicocokkan dengan master barang lewat kode dan departemennya; akun COA mengikuti master barang. Tidak ada barang baru yang dibuat dari Excel.">
            Unggah berkas
          </SectionTitle>
          <ImporRabForm />
        </Card>
      )}
    </>
  );
}
