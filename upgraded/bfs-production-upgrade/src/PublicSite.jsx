import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Building2, CheckCircle2, ChevronRight, FileText, Headset, IndianRupee, ShieldCheck } from 'lucide-react';
import './public-site.css';

const SUPPORT_EMAIL = (import.meta.env.VITE_PUBLIC_SUPPORT_EMAIL || 'bharatfinservbly@gmail.com').trim();
const SUPPORT_PHONE = (import.meta.env.VITE_PUBLIC_SUPPORT_PHONE || '+91 7017902097').trim();
const BUSINESS_ADDRESS = (import.meta.env.VITE_PUBLIC_BUSINESS_ADDRESS || '00, DD Puram, Bareilly, Uttar Pradesh 243122, India').trim();
const BUSINESS_NAME = (import.meta.env.VITE_PUBLIC_LEGAL_NAME || 'Bharat Financial Services').trim();
const LAST_UPDATED = '11 December 2026';

const policyPages = {
  '/terms-and-conditions': 'terms',
  '/refunds-and-cancellations': 'refunds',
  '/privacy-policy': 'privacy',
  '/shipping-and-delivery': 'shipping',
  '/contact-us': 'contact'
};

const services = [
  { title: 'Home Loan', description: 'Enquiry assistance for home purchase, construction and eligible home-loan requirements.' },
  { title: 'Personal Loan', description: 'Guidance to explore personal financing options from relevant lending institutions.' },
  { title: 'Loan Against Property', description: 'Enquiry assistance for eligible property-backed financing requirements.' },
  { title: 'New Car Loan', description: 'Support with enquiries for financing a new vehicle.' },
  { title: 'Used Car Loan', description: 'Support with enquiries for financing an eligible pre-owned vehicle.' }
];

function SiteHeader() {
  return <header className="public-header">
    <a className="public-brand" href="/" aria-label="Bharat Financial Services home">
      <span className="public-brand-icon"><Building2 size={22} /></span>
      <span><b>Bharat Financial Services</b><small>LOAN ENQUIRY & AGENT PARTNER SUPPORT</small></span>
    </a>
    <nav className="public-nav" aria-label="Main navigation">
      <a href="/#services">Services</a>
      <a href="/contact-us">Contact</a>
      <a className="public-nav-login" href="/workspace">Agent / Admin login <ArrowUpRight size={15} /></a>
    </nav>
  </header>;
}

function SiteFooter() {
  return <footer className="public-footer">
    <div className="public-footer-main">
      <div><b>Bharat Financial Services</b><p>Loan enquiry assistance, Digital Seva Partner (CSC VLE) and Banking Sales Representative programmes.</p></div>
      <div className="public-footer-links">
        <a href="/contact-us">Contact Us</a>
        <a href="/terms-and-conditions">Terms & Conditions</a>
        <a href="/refunds-and-cancellations">Refunds & Cancellations</a>
        <a href="/privacy-policy">Privacy Policy</a>
        <a href="/shipping-and-delivery">Shipping & Delivery</a>
      </div>
    </div>
    <p className="public-footer-bottom">© {new Date().getFullYear()} {BUSINESS_NAME}. All amounts shown on this website are in Indian Rupees (INR).</p>
  </footer>;
}

function ContactDetails() {
  const configured = Boolean(BUSINESS_NAME && SUPPORT_EMAIL && SUPPORT_PHONE && BUSINESS_ADDRESS);
  return <section className="public-contact-details">
    <div className="public-contact-detail"><span>Business name</span><b>{BUSINESS_NAME}</b></div>
    <div className="public-contact-detail"><span>Email</span>{SUPPORT_EMAIL ? <a href={'mailto:' + SUPPORT_EMAIL}>{SUPPORT_EMAIL}</a> : <b>Official support email not configured</b>}</div>
    <div className="public-contact-detail"><span>Phone</span>{SUPPORT_PHONE ? <a href={'tel:' + SUPPORT_PHONE.replace(/[^\d+]/g, '')}>{SUPPORT_PHONE}</a> : <b>Official support phone not configured</b>}</div>
    <div className="public-contact-detail"><span>Business address</span><b>{BUSINESS_ADDRESS || 'Registered / business address not configured'}</b></div>
    {!configured && <p className="public-config-warning">Contact details must be added in the Netlify environment variables before submitting this website for merchant review.</p>}
  </section>;
}

function PolicyContent({ page }) {
  if (page === 'terms') return <article className="policy-copy">
    <p className="policy-date">Last updated: {LAST_UPDATED}</p>
    <h2>1. About our services</h2>
    <p>Bharat Financial Services provides loan enquiry assistance for home loans, personal loans, loans against property, new car loans and used car loans. We also accept applications for our Digital Seva Partner (CSC VLE) and Banking Sales Representative programmes. Submitting an enquiry is not a loan offer or approval.</p>
    <h2>2. Loan decisions and charges</h2>
    <p>Where a bank, NBFC or other lending institution is involved, that institution independently decides eligibility, approval, interest rate, loan amount, tenure, repayment terms and applicable charges. Review the lender's written terms before accepting any offer. Do not treat website information as a guarantee of credit.</p>
    <h2>3. Agent programme application fees</h2>
    <p>The current Digital Seva Partner (CSC VLE) and Banking Sales Representative application fees are displayed separately in INR before payment. The Digital Seva Partner default fee is ₹499 and the Banking Sales Representative default fee is ₹0; the administrator may change either amount. Where a fee applies, payment covers application processing and review only. It does not guarantee approval, an Agent ID or access to the platform.</p>
    <h2>4. Your responsibilities</h2>
    <p>Provide accurate, current information and submit only information you are authorised to share. Do not misuse the website, submit false applications or attempt unauthorised access.</p>
    <h2>5. Payments and third-party services</h2>
    <p>Application payments, when applicable, are processed through Cashfree. Payment confirmation is subject to gateway and server verification. Banks, lenders and payment providers may have separate terms that apply to their services.</p>
    <h2>6. Changes and contact</h2>
    <p>We may update these terms when our services or legal requirements change. Continued use after an update means you accept the updated terms. For questions, use the contact details on our <a href="/contact-us">Contact Us</a> page.</p>
  </article>;

  if (page === 'refunds') return <article className="policy-copy">
    <p className="policy-date">Last updated: {LAST_UPDATED}</p>
    <h2>Loan enquiries</h2>
    <p>Submitting a loan enquiry on this website does not require a payment. Any lender processing fee, interest, insurance premium or other charge will be determined and disclosed by the relevant institution separately.</p>
    <h2>Agent programme application fees</h2>
    <p>Where a Digital Seva Partner (CSC VLE) or Banking Sales Representative application fee is displayed and paid, it covers application processing and manual review. Once an application has been created and submitted for review, that fee is non-refundable, including where an application is not approved or the applicant later withdraws it. A programme with a displayed fee of ₹0 has no application payment to refund.</p>
    <h2>Duplicate, failed or unlinked payments</h2>
    <p>Contact us if you were debited more than once, the payment failed but money was deducted, or a successful payment was not linked to your application. We will check the Cashfree transaction and application records. Where a duplicate or erroneous charge is confirmed, the eligible amount will be returned to the original payment method.</p>
    <h2>How to request help</h2>
    <p>Share your registered email, application ID (if available), Cashfree order ID and payment date through the contact details on our <a href="/contact-us">Contact Us</a> page. Do not send your full card number, UPI PIN, password or OTP. Approved refunds are initiated to the original payment source; the time taken to appear depends on the bank or payment provider.</p>
    <h2>Cancellations</h2>
    <p>You may request cancellation of a pending Digital Seva Partner or Banking Sales Representative application by contacting us. Cancellation does not make a submitted application fee refundable once processing and review have started. Loan applications made with a lender must be cancelled directly with that lender under its terms.</p>
  </article>;

  if (page === 'privacy') return <article className="policy-copy">
    <p className="policy-date">Last updated: {LAST_UPDATED}</p>
    <h2>Information we collect</h2>
    <p>Depending on the service, we may collect your name, email, phone number, address, city, loan enquiry details, employment and income information, agent programme, business or bank details, application status and documents you choose to upload. Basic device and usage information may also be collected for security and operation.</p>
    <h2>How we use information</h2>
    <p>We use information to respond to enquiries, assess and process Digital Seva Partner (CSC VLE) and Banking Sales Representative applications, verify payments when applicable, review applications, provide account access, maintain records and protect the website.</p>
    <h2>Sharing</h2>
    <p>Information may be accessed by authorised BFS personnel and service providers who help operate the website, store documents, send verification messages or process payments. Loan enquiry details may be shared with a relevant lending institution only when you ask us to proceed with an application or otherwise authorise that sharing. We may disclose information when required by law or a lawful authority.</p>
    <h2>Payments and document security</h2>
    <p>Cashfree processes agent programme application payments when a fee applies. We use transaction references and payment status to reconcile payments; payment credentials should be entered only on the authorised checkout. Documents submitted through the applicant portal are intended to be stored privately and linked to the relevant application. Do not send passwords, OTPs, UPI PINs or unnecessary identity details through free-text fields.</p>
    <h2>Retention and your choices</h2>
    <p>We retain information for as long as needed for the stated purposes, account administration, dispute handling and applicable legal obligations. You may request access, correction or deletion of information, subject to records we are required to retain.</p>
    <h2>Privacy questions</h2>
    <p>For privacy requests or questions about your information, contact us using the details on our <a href="/contact-us">Contact Us</a> page. We may need to verify your identity before acting on a request.</p>
  </article>;

  if (page === 'shipping') return <article className="policy-copy">
    <p className="policy-date">Last updated: {LAST_UPDATED}</p>
    <h2>No physical shipping</h2>
    <p>Bharat Financial Services provides enquiry assistance and online application services. We do not sell or ship physical products through this website. Therefore, courier delivery charges, shipping regions and physical return arrangements do not apply.</p>
    <h2>Digital service delivery</h2>
    <p>Loan enquiries, Digital Seva Partner (CSC VLE) applications and Banking Sales Representative applications are submitted online. Application acknowledgements, verification steps and status updates are provided through the website or the communication channel associated with your account, where available.</p>
    <h2>Application review</h2>
    <p>Agent applications are subject to the payment requirement shown for the selected programme and manual review. An Agent ID and platform access are provided only after approval. Payment alone does not mean that an application is approved. Review time may vary depending on the information and checks required.</p>
    <h2>Loan services</h2>
    <p>Loan decisions, document requirements, disbursement and any physical or digital delivery of lender documents are controlled by the relevant lending institution. Please follow that institution's instructions for delivery or collection.</p>
    <h2>Help</h2>
    <p>For an application or delivery-status query, contact us through the details on our <a href="/contact-us">Contact Us</a> page.</p>
  </article>;

  return <article className="policy-copy">
    <p className="policy-date">We are available for questions about our loan enquiry services, Digital Seva Partner (CSC VLE) and Banking Sales Representative applications, payments and privacy requests.</p>
    <ContactDetails />
    <h2>Payment support</h2>
    <p>For a payment query, include your registered email and Cashfree order ID. Never share card PINs, UPI PINs, OTPs or account passwords.</p>
    <h2>Business and service information</h2>
    <p>Our website lists loan enquiry assistance for home loans, personal loans, loans against property, new car loans and used car loans, along with Digital Seva Partner (CSC VLE) and Banking Sales Representative applications.</p>
  </article>;
}

export default function PublicSite() {
  const [fees, setFees] = useState({ csc: 499, sales: 0 });
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  const page = policyPages[path] || 'home';

  useEffect(() => {
    let active = true;
    fetch('/.netlify/functions/registration-fee', { headers: { accept: 'application/json' } })
      .then(response => response.ok ? response.json() : Promise.reject(new Error('Fee unavailable')))
      .then(data => { if (active) setFees({ csc: Number(data.fees?.csc ?? data.fee ?? 499), sales: Number(data.fees?.sales ?? 0) }); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const feeText = Number(fees.csc)>0 ? '₹' + Number(fees.csc).toLocaleString('en-IN') : 'No fee';
  const salesFeeText = Number(fees.sales)>0 ? '₹' + Number(fees.sales).toLocaleString('en-IN') : 'No fee';

  return <div className="public-site">
    <SiteHeader />
    {page === 'home' ? <>
      <main>
        <section className="public-hero">
          <div className="public-hero-copy">
            <span className="public-eyebrow"><i /> FINANCIAL SERVICES · INDIA</span>
            <h1>Loan enquiries, with <em>clear next steps.</em></h1>
            <p>Explore loan enquiry assistance and apply to join as a Digital Seva Partner (CSC VLE) or Banking Sales Representative.</p>
            <div className="public-hero-actions"><a className="public-button" href="/contact-us">Contact our team <ArrowUpRight size={17} /></a><a className="public-text-link" href="/workspace">Agent / Admin login <ChevronRight size={16} /></a></div>
            <div className="public-trust-note"><ShieldCheck size={16} /> Clear information · Secure application workflow · INR payments</div>
          </div>
          <div className="public-hero-panel">
            <span className="public-panel-kicker">OUR SERVICES</span>
            <b>Support across five loan enquiry categories</b>
            <div className="public-panel-rows"><span>Home Loan</span><span>Personal Loan</span><span>Loan Against Property</span><span>New & Used Car Loans</span></div>
            <div className="public-panel-price"><span>Digital Seva Partner (CSC VLE)</span><strong>{feeText}</strong><small>Banking Sales Representative: {salesFeeText}</small><small>Application fees in INR · final amount shown before payment</small></div>
          </div>
        </section>

        <section className="public-section" id="services">
          <div className="public-section-heading"><span className="public-eyebrow">SERVICES</span><h2>Explore our loan services</h2><p>Tell us what you need. Availability, eligibility and final loan terms depend on the relevant lending institution.</p></div>
          <div className="public-service-grid">{services.map((service, index) => <article className="public-service-card" key={service.title}><span className="public-service-number">0{index + 1}</span><h3>{service.title}</h3><p>{service.description}</p><a href="/contact-us">Enquire about this service <ArrowUpRight size={15} /></a></article>)}</div>
        </section>

        <section className="public-price-section">
          <div><span className="public-eyebrow">DIGITAL SEVA PARTNER PROGRAMME</span><h2>Apply as a Digital Seva Partner (CSC VLE)</h2><p>Complete email verification, submit your details and follow the application review process. Where a fee applies, the amount is shown before payment. Payment does not guarantee approval.</p></div>
          <div className="public-price-card"><span>Current application fee</span><strong>{feeText}</strong><small>Indian Rupees (INR)</small><a className="public-button" href="/workspace?apply=1&amp;agentType=csc">Apply & continue <ArrowUpRight size={16} /></a></div>
        </section>
        <section className="public-price-section">
          <div><span className="public-eyebrow">BANKING SALES PROGRAMME</span><h2>Apply as a Banking Sales Representative</h2><p>Submit your details for review by the BFS team. This is a separate programme from the Digital Seva Partner (CSC VLE) role.</p></div>
          <div className="public-price-card"><span>Current application fee</span><strong>{salesFeeText}</strong><small>Indian Rupees (INR)</small><a className="public-button" href="/workspace?apply=1&amp;agentType=sales">Apply & continue <ArrowUpRight size={16} /></a></div>
        </section>

        <section className="public-disclaimer"><b>Important information</b><p>Submitting a loan enquiry is not a credit offer or approval. The lending institution makes the final decision and sets the interest rate, loan amount, repayment schedule and applicable charges. Review the lender's written terms before proceeding.</p></section>
      </main>
    </> : <main className="public-policy-main">
      <div className="public-policy-heading"><a href="/">Home</a><span>/</span><span>{page === 'terms' ? 'Terms & Conditions' : page === 'refunds' ? 'Refunds & Cancellations' : page === 'privacy' ? 'Privacy Policy' : page === 'shipping' ? 'Shipping & Delivery' : 'Contact Us'}</span></div>
      <div className="public-policy-layout">
        <aside className="public-policy-sidebar"><span className="public-eyebrow">INFORMATION</span><h1>{page === 'terms' ? 'Terms & Conditions' : page === 'refunds' ? 'Refunds & Cancellations' : page === 'privacy' ? 'Privacy Policy' : page === 'shipping' ? 'Shipping & Delivery' : 'Contact Us'}</h1><p>Bharat Financial Services</p><nav>
          <a className={page === 'contact' ? 'selected' : ''} href="/contact-us">Contact Us</a>
          <a className={page === 'terms' ? 'selected' : ''} href="/terms-and-conditions">Terms & Conditions</a>
          <a className={page === 'refunds' ? 'selected' : ''} href="/refunds-and-cancellations">Refunds & Cancellations</a>
          <a className={page === 'privacy' ? 'selected' : ''} href="/privacy-policy">Privacy Policy</a>
          <a className={page === 'shipping' ? 'selected' : ''} href="/shipping-and-delivery">Shipping & Delivery</a>
        </nav></aside>
        <section className="public-policy-content"><PolicyContent page={page} /></section>
      </div>
    </main>}
    <SiteFooter />
  </div>;
}
