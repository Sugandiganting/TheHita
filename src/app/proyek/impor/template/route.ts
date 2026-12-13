import { tolakTanpaHak } from '@/lib/hak-akses-server';
import { templateProyek } from '@/lib/template-proyek-server';

export const dynamic = 'force-dynamic';

/** Mengunduh template impor proyek, berisi cabang dan COA dari sistem saat ini. */
export async function GET() {
  const tanpaHak = await tolakTanpaHak('proyek.impor');
  if (tanpaHak) return new Response(tanpaHak, { status: 403 });
  const wb = await templateProyek();
  const isi = await wb.xlsx.writeBuffer();
  return new Response(new Uint8Array(isi as ArrayBuffer), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="Template_Impor_Proyek.xlsx"',
    },
  });
}
