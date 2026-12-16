import { MainLayout } from '@/components/layout/MainLayout';
import PartnerPortal from './PartnerPortal';

/** Painel da empresa parceira para o dono logado no app (sem link/PIN). */
export default function MyPartner() {
  return <PartnerPortal authMode embedded={(node) => <MainLayout>{node}</MainLayout>} />;
}
