import { useState } from 'react';
import { ArrowRight, Building2, Check, FileText, Mail, MapPin, Phone, ShieldCheck } from 'lucide-react';
import { formatINR } from '../utils/format';

interface PublicSiteProps {
  fees: { cscFee: number; salesFee: number };
  onOpenLogin: () => void;
  onOpenApply: (defaultType?: 'csc' | 'sales') => void;
}

type LegalTab = 'terms' | 'refunds' | 'privacy' | 'shipping' | null;

const LOAN_PRODUCTS = [
  {
    index: '01',
    title: 'Home Loan',
    summary: 'Assistance for home purchase, construction, and balance-transfer enquiries with leading public and private lenders.',
  },
  {
    index: '02',
    title: 'Loan Against Property',
    summary: 'Structured enquiry coordination for residential and commercial property-backed capital requirements.',
  },
  {
    index: '03',
    title: 'Personal Loan',
    summary: 'Guided documentation and eligibility review for salaried and self-employed retail financing.',
  },
  {
    index: '04',
    title: 'New & Used Car Loan',
    summary: 'Dealer quotation checks, valuation coordination, and fast turnaround for passenger vehicle financing.',
  },
  {
    index: '05',
    title: 'Business Loan',
    summary: 'Working-capital and expansion financing enquiries backed by GST, ITR, and banking verification.',
  },
];

const LEGAL_COPY: Record<Exclude<LegalTab, null>, { title: string; body: string[] }> = {
  terms: {
    title: 'Terms & Conditions',
    body: [
      'Bharat Financial Services provides loan enquiry facilitation, documentation readiness, and authorised partner coordination services. Loan sanction and disbursement remain at the sole discretion of the respective regulated bank or NBFC.',
      'Partner registration fees (where applicable) cover onboarding verification, portal activation, and partner support setup. Submitting false KYC or customer records leads to immediate account suspension.',
      'All monetary amounts shown across the portal and partner onboarding pages are denominated in Indian Rupees (INR).',
    ],
  },
  refunds: {
    title: 'Refunds & Cancellations',
    body: [
      'Digital Seva Partner (CSC VLE) registration payments are verified directly in our bank account via Direct UPI. Duplicate payments are automatically flagged for priority refund review.',
      'If an application is cancelled before manual verification starts, applicants may request a refund within 7 working days by contacting bharatfinservbly@gmail.com with the payment reference ID.',
      'Approved refunds are processed to the original payment method within 7–10 business days subject to banking settlement timelines.',
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    body: [
      'Applicant and customer records are stored under role-based access control. Private internal notes, televerification records, and uploaded documents are restricted to authorised staff and the System Owner.',
      'We minimise sensitive identifier collection by storing masked last-4 PAN and identity proof references in structured televerification forms.',
      'For correction or deletion requests, reach our support desk with your registered mobile number and application or lead reference ID.',
    ],
  },
  shipping: {
    title: 'Shipping & Delivery',
    body: [
      'Bharat Financial Services delivers all partner onboarding credentials, workspace access, verification dossiers, and loan facilitation updates digitally.',
      'No physical goods are shipped. Verified partner portal access is activated upon document review and fee reconciliation (where applicable).',
    ],
  },
};

export function PublicSite({ fees, onOpenLogin, onOpenApply }: PublicSiteProps) {
  const [legalTab, setLegalTab] = useState<LegalTab>(null);

  return (
    <div className="min-h-screen bg-[#F6F8FA] text-[#0F172A] flex flex-col">
      {/* Strict 3-zone top bar contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-[#E2E8F0]">
        <div className="max-w-[1200px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a href="#top" className="text-[17px] font-bold tracking-[-0.02em] text-[#0F172A] whitespace-nowrap shrink-0">
            Bharat Financial Services
          </a>

          <nav className="hidden md:flex items-center gap-7 text-[14px] font-medium text-[#475569]" aria-label="Main navigation">
            <a href="#services" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">Services</a>
            <a href="#programmes" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">Programmes</a>
            <a href="#workflow" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">Workflow</a>
            <a href="#contact" className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0">Contact</a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenLogin}
              className="px-4 py-2 text-[13px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Portal Sign In
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero Split */}
        <section className="max-w-[1200px] mx-auto px-6 pt-12 pb-10 lg:pt-16 lg:pb-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-[13px] font-semibold text-[#1D4ED8] tracking-wide mb-4">
                Loan Enquiry & Partner Operations · Bareilly, Uttar Pradesh
              </p>
              <h1
                className="text-[clamp(2.2rem,3.8vw,3.4rem)] font-bold leading-[1.08] tracking-[-0.03em] text-[#0F172A] max-w-[16ch]"
                style={{ textWrap: 'balance' }}
              >
                Disciplined loan origination for partners and lenders.
              </h1>
              <p className="mt-5 text-[16px] leading-[1.65] text-[#475569] max-w-[54ch]">
                Structured customer enquiry intake, 13-section televerification dossiers, role-scoped document vaults, and verified payment reconciliation — built for Digital Seva Partners (CSC VLE) and Banking Sales Representatives.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={onOpenLogin}
                  className="inline-flex items-center gap-2 px-5 py-3 text-[14px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  Open Live Workspace
                  <ArrowRight size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onOpenApply('csc')}
                  className="inline-flex items-center gap-2 px-5 py-3 text-[14px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  Apply as Partner
                </button>
              </div>
              <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-[#64748B]">
                <span>Role-based access control</span>
                <span aria-hidden="true">·</span>
                <span>Masked KYC dossiers</span>
                <span aria-hidden="true">·</span>
                <span>Direct-to-bank UPI payments</span>
              </div>
            </div>

            <div className="lg:col-span-6 relative rounded-xl overflow-hidden border border-[#E2E8F0] bg-[#0F172A] min-h-[300px] lg:min-h-[420px]">
              <img
                src="/src/assets/images/bfs_hero_office_1798239633910.jpg"
                alt="Bharat Financial Services advisory boardroom in India"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover object-center"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0F172A]/75 via-[#0F172A]/15 to-transparent" />
              <div className="absolute bottom-5 left-5 right-5 text-white">
                <p className="text-[12px] font-medium text-white/80">Bharat Financial Services</p>
                <p className="text-[15px] font-semibold mt-0.5">Centralised sourcing desk for Home, Property, Vehicle, Personal & Business Loans.</p>
              </div>
            </div>
          </div>

          {/* 4-column summary strip directly below hero */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 border border-[#E2E8F0] bg-white rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
            {[
              { value: '5 Products', label: 'Home, LAP, Personal, Vehicle & Business' },
              { value: '13 Sections', label: 'Structured televerification & PDF dossier' },
              { value: formatINR(fees.cscFee), label: 'CSC VLE partner registration fee' },
              { value: formatINR(fees.salesFee), label: 'Banking Sales Representative fee' },
            ].map(item => (
              <div key={item.label} className="p-6">
                <p className="font-mono tabular-nums text-[22px] font-semibold tracking-tight text-[#0F172A]">{item.value}</p>
                <p className="mt-1 text-[13px] text-[#64748B] leading-snug">{item.label}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Services */}
        <section id="services" className="border-t border-[#E2E8F0] bg-white">
          <div className="max-w-[1200px] mx-auto px-6 py-16">
            <div className="max-w-2xl">
              <p className="text-[13px] font-semibold text-[#1D4ED8] mb-2">Loan Advisory Coverage</p>
              <h2 className="text-[30px] font-bold tracking-[-0.02em] text-[#0F172A]">
                Structured enquiry assistance across retail & secured credit
              </h2>
            </div>

            <div className="mt-10 divide-y divide-[#E2E8F0] border-t border-b border-[#E2E8F0]">
              {LOAN_PRODUCTS.map(product => (
                <div key={product.index} className="py-6 grid grid-cols-1 md:grid-cols-12 gap-4 items-baseline">
                  <span className="md:col-span-1 font-mono tabular-nums text-[13px] text-[#64748B]">{product.index}.</span>
                  <h3 className="md:col-span-4 text-[18px] font-semibold text-[#0F172A]">{product.title}</h3>
                  <p className="md:col-span-7 text-[15px] text-[#475569] leading-relaxed">{product.summary}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Partner Programmes */}
        <section id="programmes" className="max-w-[1200px] mx-auto px-6 py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-5 rounded-xl overflow-hidden border border-[#E2E8F0] bg-white min-h-[280px]">
              <img
                src="/src/assets/images/bfs_partner_desk_1798239636038.jpg"
                alt="Financial partner workstation with loan files and charts"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>

            <div className="lg:col-span-7 flex flex-col justify-between gap-6">
              <div>
                <p className="text-[13px] font-semibold text-[#1D4ED8] mb-2">Partner Onboarding Programmes</p>
                <h2 className="text-[30px] font-bold tracking-[-0.02em] text-[#0F172A]">
                  Two sourcing tracks with strict programme isolation
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="p-6 bg-white border border-[#E2E8F0] rounded-xl flex flex-col justify-between">
                  <div>
                    <p className="text-[13px] font-semibold text-[#475569]">Digital Seva Partner (CSC VLE)</p>
                    <p className="mt-2 font-mono tabular-nums text-[28px] font-bold text-[#0F172A]">{formatINR(fees.cscFee)}</p>
                    <p className="text-[12px] text-[#64748B]">One-time verification fee · INR</p>
                    <ul className="mt-5 space-y-2.5 text-[14px] text-[#334155]">
                      <li className="flex items-start gap-2"><Check size={16} className="text-[#15803D] shrink-0 mt-0.5" /><span>Unique Agent ID (e.g. BFS-CSC-1042)</span></li>
                      <li className="flex items-start gap-2"><Check size={16} className="text-[#15803D] shrink-0 mt-0.5" /><span>Private lead submission & live status</span></li>
                      <li className="flex items-start gap-2"><Check size={16} className="text-[#15803D] shrink-0 mt-0.5" /><span>Secure supporting document upload</span></li>
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenApply('csc')}
                    className="mt-6 w-full py-2.5 px-4 text-[13px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg transition-colors cursor-pointer"
                  >
                    Apply as CSC VLE
                  </button>
                </div>

                <div className="p-6 bg-white border border-[#E2E8F0] rounded-xl flex flex-col justify-between">
                  <div>
                    <p className="text-[13px] font-semibold text-[#475569]">Banking Sales Representative</p>
                    <p className="mt-2 font-mono tabular-nums text-[28px] font-bold text-[#0F172A]">{formatINR(fees.salesFee)}</p>
                    <p className="text-[12px] text-[#64748B]">
                      {fees.salesFee > 0 ? 'One-time verification fee · INR' : 'Zero onboarding fee · Subject to review'}
                    </p>
                    <ul className="mt-5 space-y-2.5 text-[14px] text-[#334155]">
                      <li className="flex items-start gap-2"><Check size={16} className="text-[#15803D] shrink-0 mt-0.5" /><span>Dedicated Sales Agent ID & territory</span></li>
                      <li className="flex items-start gap-2"><Check size={16} className="text-[#15803D] shrink-0 mt-0.5" /><span>Scoped Sales Manager coordination</span></li>
                      <li className="flex items-start gap-2"><Check size={16} className="text-[#15803D] shrink-0 mt-0.5" /><span>Automated email/in-app status alerts</span></li>
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenApply('sales')}
                    className="mt-6 w-full py-2.5 px-4 text-[13px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg transition-colors cursor-pointer"
                  >
                    Apply as Sales Rep
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Workflow & Safeguards */}
        <section id="workflow" className="border-t border-[#E2E8F0] bg-white">
          <div className="max-w-[1200px] mx-auto px-6 py-16">
            <div className="max-w-2xl">
              <p className="text-[13px] font-semibold text-[#1D4ED8] mb-2">Operational Architecture</p>
              <h2 className="text-[30px] font-bold tracking-[-0.02em] text-[#0F172A]">
                Built for accountability from lead intake to disbursement
              </h2>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-3 gap-8">
              {[
                {
                  icon: ShieldCheck,
                  title: 'Strict access isolation',
                  desc: 'Agents see only their own leads. Staff roles are scoped by programme (CSC vs Sales) and explicit permissions. Internal notes stay System Owner only.',
                },
                {
                  icon: FileText,
                  title: 'Televerification & PDF dossiers',
                  desc: 'Complete 13-section structured loan verification forms with masked PAN/ID fields and export clean multi-page PDF dossiers directly from the browser.',
                },
                {
                  icon: Building2,
                  title: 'Direct-to-bank UPI verification',
                  desc: 'Accept direct bank UPI payments with custom customer links, automatic multi-bank alert matching, and replay-safe signed webhooks.',
                },
              ].map(card => {
                const Icon = card.icon;
                return (
                  <div key={card.title} className="pt-6 border-t border-[#CBD5E1]">
                    <Icon size={20} className="text-[#1D4ED8]" aria-hidden="true" />
                    <h3 className="mt-4 text-[17px] font-semibold text-[#0F172A]">{card.title}</h3>
                    <p className="mt-2 text-[14px] leading-relaxed text-[#475569]">{card.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Contact */}
        <section id="contact" className="max-w-[1200px] mx-auto px-6 py-16">
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
            <div className="md:col-span-5">
              <p className="text-[13px] font-semibold text-[#1D4ED8] mb-2">Contact Desk</p>
              <h2 className="text-[24px] font-bold tracking-[-0.02em] text-[#0F172A]">Bharat Financial Services</h2>
              <p className="mt-2 text-[14px] text-[#475569]">
                For partner onboarding verification, payment reconciliation queries, or compliance requests.
              </p>
            </div>
            <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-6 text-[14px]">
              <div className="flex items-start gap-3">
                <Mail size={18} className="text-[#64748B] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-[12px] font-medium text-[#64748B]">Support Email</p>
                  <p className="font-medium text-[#0F172A]">bharatfinservbly@gmail.com</p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Phone size={18} className="text-[#64748B] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-[12px] font-medium text-[#64748B]">Support Phone</p>
                  <p className="font-mono tabular-nums font-medium text-[#0F172A]">+91 7017902097</p>
                </div>
              </div>
              <div className="sm:col-span-2 flex items-start gap-3">
                <MapPin size={18} className="text-[#64748B] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="text-[12px] font-medium text-[#64748B]">Registered Office</p>
                  <p className="font-medium text-[#0F172A]">00, DD Puram, Bareilly, Uttar Pradesh 243122, India</p>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E2E8F0] bg-white">
        <div className="max-w-[1200px] mx-auto px-6 py-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <p className="text-[13px] text-[#64748B]">
            © {new Date().getFullYear()} Bharat Financial Services · All amounts in Indian Rupees (INR).
          </p>
          <div className="flex flex-wrap items-center gap-5 text-[13px] font-medium text-[#475569]">
            <button type="button" onClick={() => setLegalTab('terms')} className="hover:text-[#0F172A] cursor-pointer">Terms & Conditions</button>
            <button type="button" onClick={() => setLegalTab('refunds')} className="hover:text-[#0F172A] cursor-pointer">Refunds & Cancellations</button>
            <button type="button" onClick={() => setLegalTab('privacy')} className="hover:text-[#0F172A] cursor-pointer">Privacy Policy</button>
            <button type="button" onClick={() => setLegalTab('shipping')} className="hover:text-[#0F172A] cursor-pointer">Shipping & Delivery</button>
          </div>
        </div>
      </footer>

      {legalTab && (
        <div
          className="fixed inset-0 z-50 bg-[#0F172A]/40 flex items-center justify-center p-4"
          onClick={() => setLegalTab(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="legal-dialog-title"
            className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl p-6 shadow-xl"
            onClick={e => e.stopPropagation()}
          >
            <h3 id="legal-dialog-title" className="text-[20px] font-bold text-[#0F172A]">
              {LEGAL_COPY[legalTab].title}
            </h3>
            <div className="mt-4 space-y-3 text-[14px] leading-relaxed text-[#475569]">
              {LEGAL_COPY[legalTab].body.map(paragraph => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setLegalTab(null)}
                className="px-4 py-2 text-[13px] font-semibold text-white bg-[#0F172A] rounded-lg hover:bg-[#1E293B] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
