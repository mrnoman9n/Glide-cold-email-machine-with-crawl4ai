import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => {
        if (!addr || typeof addr === 'string') reject(new Error('Failed to allocate free port'));
        else resolve(addr.port);
      });
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

function spawnGlideServer(env: Record<string, string>): {
  proc: ChildProcess;
  stop: () => Promise<void>;
} {
  const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');
  const proc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });

  const stop = async () => {
    if (proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          if (proc.pid) process.kill(-proc.pid, 'SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 4000);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        if (proc.pid) process.kill(-proc.pid, 'SIGTERM');
        else proc.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  };

  return { proc, stop };
}

function cleanupDbFiles(base: string) {
  for (const suffix of ['', '-shm', '-wal']) {
    try {
      fs.unlinkSync(`${base}${suffix}`);
    } catch {
      // ignore
    }
  }
}

async function main() {
  const dbPathDirect = path.join(os.tmpdir(), `glide-intel-direct-${Date.now()}.db`);
  const dbPathHttp = path.join(os.tmpdir(), `glide-intel-http-${Date.now()}.db`);
  const webhookSecret = 'test-webhook-secret-987654321';
  const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const sessSecret = 'intel-session-secret-0123456789abcdef';

  process.env.GLIDE_DB_PATH = dbPathDirect;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_FORCE_CALIBRATION = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';
  process.env.GLIDE_ALLOW_LOCALHOST_CRAWL = '1';
  process.env.ENCRYPTION_KEY = encKey;
  process.env.SESSION_SECRET = sessSecret;
  process.env.EMAIL_WEBHOOK_SECRET = webhookSecret;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Multi-industry local mock web server
  const siteServer = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

    if (reqPath.startsWith('/thin')) {
      res.end('<html><head><title>Parked</title></head><body><p>Coming soon.</p></body></html>');
      return;
    }

    if (reqPath === '/hvac' || reqPath === '/hvac/services' || reqPath === '/hvac/contact') {
      res.end(`
        <html><head><title>Summit Heating & Cooling | Austin TX</title></head>
        <body>
          <nav><a href="/hvac/services">Services</a><a href="/hvac/contact">Contact</a></nav>
          <h1>Summit Heating & Cooling — 24/7 Emergency AC Repair</h1>
          <p>Serving residential homeowners in Austin TX with AC repair, furnace replacement, and seasonal maintenance plans.</p>
          <p>Call dispatch 24/7 at (512) 555-0111 or submit our emergency contact form.</p>
          <form action="/hvac/quote"><input name="phone"/><button>Request AC Dispatch</button></form>
        </body></html>
      `);
      return;
    }

    if (reqPath === '/plumbing' || reqPath === '/plumbing/services' || reqPath === '/plumbing/book') {
      res.end(`
        <html><head><title>Cascade Plumbing & Drain | Seattle WA</title></head>
        <body>
          <nav><a href="/plumbing/services">Services</a><a href="/plumbing/book">Book</a></nav>
          <h1>Cascade Plumbing & Drain</h1>
          <p>Residential and commercial slab leak detection, hydro-jetting, trenchless sewer repair, and tankless water heaters in Seattle.</p>
          <p>Call (206) 555-0122. No instant online dispatch scheduler — quotes are callback-only.</p>
          <form action="/plumbing/callback"><input name="name"/><button>Request Callback</button></form>
        </body></html>
      `);
      return;
    }

    if (reqPath === '/dealership' || reqPath === '/dealership/inventory' || reqPath === '/dealership/financing') {
      res.end(`
        <html><head><title>Crestline Auto Group | Dallas TX Pre-Owned & Certified Vehicles</title></head>
        <body>
          <nav><a href="/dealership/inventory">Inventory</a><a href="/dealership/financing">Financing</a></nav>
          <h1>Crestline Auto Group — Pre-Owned SUVs, Trucks & Auto Financing</h1>
          <p>Browse 180+ inspected pre-owned trucks, SUVs, and sedans in Dallas, TX. Apply for financing online and book a showroom test drive.</p>
          <p>Internet sales desk handles vehicle availability inquiries via web lead form and phone (214) 555-0190. Trade-in appraisals available daily.</p>
          <form action="/dealership/test-drive"><input name="vehicle"/><button>Check Vehicle Availability</button></form>
        </body></html>
      `);
      return;
    }

    if (reqPath === '/roofing' || reqPath === '/roofing/services' || reqPath === '/roofing/contact') {
      res.end(`
        <html><head><title>Ironclad Roofing & Storm Restoration | Denver CO</title></head>
        <body>
          <nav><a href="/roofing/services">Roofing Services</a><a href="/roofing/contact">Free Inspection</a></nav>
          <h1>Ironclad Roofing & Storm Restoration</h1>
          <p>Hail damage inspections, insurance claim support, standing seam metal roofs, and asphalt shingle replacement across Denver and Boulder.</p>
          <p>Schedule an aerial storm inspection via phone (303) 555-0188 or inspection request form.</p>
          <form action="/roofing/inspect"><input name="address"/><button>Schedule Roof Inspection</button></form>
        </body></html>
      `);
      return;
    }

    if (reqPath === '/dental' || reqPath === '/dental/booking' || reqPath === '/dental/services') {
      res.end(`
        <html><head><title>Harborview Family & Cosmetic Dentistry | Tampa FL</title></head>
        <body>
          <nav><a href="/dental/services">Treatments</a><a href="/dental/booking">New Patients</a></nav>
          <h1>Harborview Family & Cosmetic Dentistry</h1>
          <p>Dental implants, Invisalign aligners, porcelain veneers, and same-day emergency dental appointments for families in Tampa, FL.</p>
          <p>New patient consult requests go through a static web form with manual front-desk callback; no self-serve chairside slot picker.</p>
          <form action="/dental/patient"><input name="email"/><button>Request Dental Appointment</button></form>
        </body></html>
      `);
      return;
    }

    if (reqPath === '/saas' || reqPath === '/saas/pricing') {
      res.end(`
        <html><head><title>MetricPulse API | Self-Serve Developer Observability SaaS</title></head>
        <body>
          <nav><a href="/saas/pricing">Pricing</a></nav>
          <h1>MetricPulse — Self-Serve Cloud Log & Trace API</h1>
          <p>100% self-serve enterprise developer SaaS platform priced per million spans via instant Stripe credit card checkout, SDK docs, and community Slack support.</p>
          <p>Built for engineering teams worldwide in San Francisco, CA. No phone sales team, no callback forms, and no local field appointments. Questions: support@metricpulse.test.</p>
        </body></html>
      `);
      return;
    }

    res.end('<html><body><h1>Default Mock Page</h1><p>General business content with contact details.</p></body></html>');
  });

  await new Promise<void>((resolve) => siteServer.listen(0, '127.0.0.1', () => resolve()));
  const siteAddr = siteServer.address();
  assert(siteAddr && typeof siteAddr !== 'string');
  const siteBaseUrl = `http://127.0.0.1:${siteAddr.port}`;

  const { db, checkpointSqlite } = await import('../server/db.ts');
  const { hashPassword, encryptSecret, signTrackingToken, verifyTrackingToken } = await import('../server/crypto.ts');
  const { setTestAiProvider } = await import('../server/ai.ts');
  const { researchLeadWebsiteWithMeta } = await import('../server/research.ts');
  const { setDryRunMailSink, processInboundImapMessage } = await import('../server/mailer.ts');
  const { generateStepForCampaignLead, processDueEmails, checkCampaignCompletion } = await import('../server/worker.ts');

  let dealershipCopyAttempt = 0;
  let repeatCopyAttempt = 0;

  setTestAiProvider(async ({ agentSlug, operation, prompt }) => {
    // 1. Multi-industry autonomous research outputs
    if (agentSlug === 'research' || operation === 'research_analysis') {
      if (prompt.includes('/thin')) {
        return JSON.stringify({
          company_overview: 'Parked minimal domain with no business details.',
          main_services: [],
          target_audience: 'Unknown',
          business_positioning: 'Unknown',
          website_observations: ['Only coming soon text found'],
          operational_challenges: [],
          bottleneck_hypotheses: [],
          opportunities: [],
          personalization_angles: [],
          recommended_framework: 'A',
          recommended_reason: 'Insufficient site content.',
          verified_facts: ['Page only says Coming soon'],
          unknown_fields: ['Services', 'Location', 'Booking flow'],
          business_intelligence: {
            business_model: 'Unknown',
            primary_products_services: [],
            target_customers: 'Unknown',
            geographical_market: 'Unknown',
            website_structure: 'Single minimal parked page',
            customer_acquisition_methods: [],
            sales_process: 'Unknown',
            communication_channels: [],
            booking_or_appointment_process: 'Unknown',
            lead_capture_mechanisms: [],
            customer_support_approach: 'Unknown',
            operational_inefficiencies: [],
            revenue_leakage_hypotheses: [],
          },
          research_sufficiency: {
            status: 'insufficient',
            reasons: ['Minimal coming-soon page with fewer than 25 words'],
            can_personalize_safely: false,
            verified_fact_count: 1,
            crawled_page_count: 1,
          },
          confidence_score: 25,
        });
      }

      if (prompt.includes('/dealership')) {
        return JSON.stringify({
          company_overview: 'Crestline Auto Group is a Dallas pre-owned dealership specializing in trucks, SUVs, and online financing.',
          main_services: ['Pre-Owned Truck & SUV Sales', 'Online Auto Financing', 'Trade-In Appraisals', 'Test Drive Scheduling'],
          target_audience: 'Dallas car buyers researching vehicle availability and financing online',
          business_positioning: 'High-volume inspected pre-owned dealer with online inventory and financing',
          website_observations: ['Vehicle availability form and online trade-in/financing pages without instant SMS showroom scheduling'],
          operational_challenges: ['Delayed response on internet vehicle availability inquiries causes buyers to visit competing lots'],
          bottleneck_hypotheses: ['Showroom test-drive leads waiting for callback while shopping multiple dealers'],
          opportunities: ['Instant response on vehicle availability and test-drive booking confirmations'],
          personalization_angles: ['Dallas pre-owned truck inventory inquiry speed and test-drive conversion'],
          recommended_framework: 'C',
          recommended_reason: 'Dealership internet sales leads go cold within minutes when checking vehicle availability across dealers.',
          verified_facts: [
            '180+ pre-owned trucks, SUVs, and sedans listed in Dallas, TX',
            'Online financing and Check Vehicle Availability form present on site',
          ],
          unknown_fields: ['BDC team headcount'],
          business_intelligence: {
            business_model: 'Retail pre-owned automotive dealership with in-house financing and trade-ins',
            primary_products_services: ['Pre-Owned Vehicles', 'Auto Financing', 'Test Drives', 'Trade-Ins'],
            target_customers: 'Retail vehicle buyers in Dallas-Fort Worth',
            geographical_market: 'Dallas, TX',
            website_structure: 'Homepage, /dealership/inventory, /dealership/financing',
            customer_acquisition_methods: ['Inventory search pages', 'Vehicle availability web forms', 'Financing pre-qualification'],
            sales_process: 'Internet sales inquiry -> vehicle availability confirmation -> showroom test drive -> financing close',
            communication_channels: ['Phone (214) 555-0190', 'Vehicle availability web form'],
            booking_or_appointment_process: 'Manual callback after submitting Check Vehicle Availability form',
            lead_capture_mechanisms: ['Check Vehicle Availability form', 'Financing application'],
            customer_support_approach: 'Internet sales desk phone line',
            operational_inefficiencies: ['Slow handoff from availability form to booked showroom test drive'],
            revenue_leakage_hypotheses: ['High-intent buyers cross-shopping 3+ dealerships book elsewhere if test-drive slots are not confirmed fast'],
          },
          opportunity_discovery: {
            business_goal: 'Convert online inventory shoppers into booked showroom test drives',
            customer_drop_off_points: ['Gap between submitting Check Vehicle Availability form and receiving showroom time options'],
            faster_communication_value: 'First dealership to confirm availability and lock a test-drive slot wins the showroom visit',
            top_opportunity: 'Automating instant availability follow-up and test-drive appointment booking on internet car leads',
            top_opportunity_evidence: 'Site uses a Check Vehicle Availability form with no instant test-drive slot confirmation',
            secondary_opportunities: ['Automated trade-in pre-appointment reminders'],
            why_relevant_now: 'Pre-owned shoppers compare inventory across Dallas dealerships simultaneously',
          },
          service_matches: [
            {
              service_name: 'Speed-to-Lead Response Automation',
              relevance: 'high',
              evidence: 'Check Vehicle Availability form without instant slot booking',
              rationale: 'Responds to inventory leads in under 60 seconds and books test drives',
            },
            {
              service_name: 'Appointment Conversion & No-Show Follow-Up',
              relevance: 'high',
              evidence: 'Showroom test-drive workflow',
              rationale: 'Reduces test-drive no-shows with automated SMS confirmation',
            },
          ],
          service_fit_summary: {
            is_good_fit: true,
            recommended_services: ['Speed-to-Lead Response Automation', 'Appointment Conversion'],
            poor_fit_reason: '',
          },
          outreach_strategy: {
            strategy_type: 'appointment_conversion',
            angle_summary: 'Turning Check Vehicle Availability inquiries into confirmed Dallas showroom test drives',
            why_this_strategy: 'Directly matches dealership internet-sales drop-off without trade/contractor clichés',
            supporting_evidence: ['Check Vehicle Availability form', '180+ pre-owned trucks and SUVs in Dallas'],
            avoid_assumptions: ['Do not mention HVAC, plumbing, or missed emergency repair calls'],
          },
          confidence_score: 88,
        });
      }

      if (prompt.includes('/dental')) {
        return JSON.stringify({
          company_overview: 'Harborview Family & Cosmetic Dentistry serves Tampa families with implants, Invisalign, and cosmetic treatments.',
          main_services: ['Dental Implants', 'Invisalign', 'Porcelain Veneers', 'Same-Day Emergency Dental'],
          target_audience: 'Tampa families and cosmetic dentistry patients',
          business_positioning: 'High-value cosmetic and family dental clinic',
          website_observations: ['Static new patient request form requiring manual front-desk callback'],
          operational_challenges: ['Front desk juggling chairside check-ins and new implant consult requests'],
          bottleneck_hypotheses: ['High-value Invisalign/implant consult inquiries wait for callback'],
          opportunities: ['Instant patient intake qualification and consult scheduling'],
          personalization_angles: ['Invisalign and implant new-patient consult booking speed'],
          recommended_framework: 'B',
          recommended_reason: 'Patient consult forms without self-serve slot picking lose cosmetic cases.',
          verified_facts: ['Offers dental implants, Invisalign, veneers in Tampa, FL', 'Static patient appointment request form'],
          unknown_fields: ['Practice management software'],
          business_intelligence: {
            business_model: 'Private cosmetic and family dental clinic',
            primary_products_services: ['Dental Implants', 'Invisalign', 'Porcelain Veneers'],
            target_customers: 'Families and cosmetic dental patients in Tampa',
            geographical_market: 'Tampa, FL',
            website_structure: 'Homepage, /dental/services, /dental/booking',
            customer_acquisition_methods: ['New patient web form', 'Cosmetic consultation pages'],
            sales_process: 'Online consult request -> front desk callback -> in-clinic evaluation -> treatment plan',
            communication_channels: ['New patient web form', 'Clinic phone'],
            booking_or_appointment_process: 'Manual callback from static form; no chairside self-scheduling',
            lead_capture_mechanisms: ['Request Dental Appointment form'],
            customer_support_approach: 'Front desk administrative staff',
            operational_inefficiencies: ['Unbooked high-LTV consult requests when front desk is busy'],
            revenue_leakage_hypotheses: ['Cosmetic/implant patients book with another Tampa clinic if consult confirmation is delayed'],
          },
          opportunity_discovery: {
            business_goal: 'Book more high-value Invisalign and implant consultations',
            customer_drop_off_points: ['Static appointment request form without immediate slot confirmation'],
            faster_communication_value: 'Immediate patient response locks high-ticket consultations before they call another clinic',
            top_opportunity: 'Converting new cosmetic patient form requests into confirmed Tampa consult slots automatically',
            top_opportunity_evidence: 'Site explicitly relies on manual front-desk callback from /dental/booking',
            secondary_opportunities: ['Pre-consult hygiene/implant reminders'],
            why_relevant_now: 'Cosmetic dental consults represent high lifetime patient value',
          },
          service_matches: [
            {
              service_name: 'Patient Consult Conversion',
              relevance: 'high',
              evidence: 'Manual front-desk callback form for implants and Invisalign',
              rationale: 'Automates consult confirmation and reduces unbooked form drop-offs',
            },
          ],
          service_fit_summary: {
            is_good_fit: true,
            recommended_services: ['Patient Consult Conversion'],
            poor_fit_reason: '',
          },
          outreach_strategy: {
            strategy_type: 'customer_experience_improvement',
            angle_summary: 'Eliminating front-desk callback friction for new Invisalign and implant patients',
            why_this_strategy: 'Tailored to private dental patient experience and cosmetic consult conversion',
            supporting_evidence: ['Dental implants and Invisalign', 'Manual callback form'],
            avoid_assumptions: ['Do not talk about field technicians or truck rolls'],
          },
          confidence_score: 86,
        });
      }

      if (prompt.includes('/roofing')) {
        return JSON.stringify({
          company_overview: 'Ironclad Roofing & Storm Restoration handles hail inspections and metal/shingle roofs in Denver & Boulder.',
          main_services: ['Hail Damage Inspections', 'Insurance Claim Support', 'Standing Seam Metal Roofs'],
          target_audience: 'Colorado homeowners dealing with storm and hail damage',
          business_positioning: 'Insurance-savvy storm restoration roofing contractor',
          website_observations: ['Aerial storm inspection form + phone line'],
          operational_challenges: ['Storm surges overwhelm inspection scheduling'],
          bottleneck_hypotheses: ['Homeowners wait on callbacks after hail events'],
          opportunities: ['Surge storm-inspection triage and instant inspection booking'],
          personalization_angles: ['Denver hail inspection intake during storm surges'],
          recommended_framework: 'A',
          recommended_reason: 'Storm surge volume creates scheduling backlogs.',
          verified_facts: ['Hail damage inspections & metal roofs in Denver/Boulder', 'Phone (303) 555-0188'],
          unknown_fields: ['Estimator count'],
          business_intelligence: {
            business_model: 'Residential storm restoration and retail roofing contractor',
            primary_products_services: ['Hail Inspections', 'Insurance Roof Claims', 'Metal & Shingle Roofs'],
            target_customers: 'Denver & Boulder homeowners',
            geographical_market: 'Denver, CO',
            website_structure: 'Homepage, /roofing/services, /roofing/contact',
            customer_acquisition_methods: ['Inspection request form', 'Phone dispatch'],
            sales_process: 'Storm inspection -> adjuster walkthrough -> replacement contract',
            communication_channels: ['Phone (303) 555-0188', 'Inspection form'],
            booking_or_appointment_process: 'Request form queued for estimator callback',
            lead_capture_mechanisms: ['Schedule Roof Inspection form'],
            customer_support_approach: 'Office estimator scheduling',
            operational_inefficiencies: ['Slow post-storm inspection scheduling'],
            revenue_leakage_hypotheses: ['Homeowners book whichever roofer confirms an inspection time first after hail'],
          },
          opportunity_discovery: {
            business_goal: 'Capture more post-storm roof inspections in Denver',
            customer_drop_off_points: ['Callback delay after hail inspection request'],
            faster_communication_value: 'Rapid inspection booking captures insurance claims first',
            top_opportunity: 'Automated post-storm inspection booking and address qualification',
            top_opportunity_evidence: 'Site uses manual Schedule Roof Inspection form',
            secondary_opportunities: ['Claim status SMS updates'],
            why_relevant_now: 'Hail season spikes inspection volume beyond manual office capacity',
          },
          service_matches: [
            {
              service_name: 'Inspection Surge Scheduling',
              relevance: 'high',
              evidence: 'Schedule Roof Inspection form in hail market',
              rationale: 'Qualifies storm addresses and books adjuster/estimator windows automatically',
            },
          ],
          service_fit_summary: {
            is_good_fit: true,
            recommended_services: ['Inspection Surge Scheduling'],
            poor_fit_reason: '',
          },
          outreach_strategy: {
            strategy_type: 'operational_opportunity',
            angle_summary: 'Locking in post-hail roof inspection windows before competing Denver crews respond',
            why_this_strategy: 'Specific to storm-restoration estimator bottlenecks',
            supporting_evidence: ['Denver hail inspections', 'Schedule Roof Inspection form'],
            avoid_assumptions: ['Avoid generic SaaS jargon'],
          },
          confidence_score: 85,
        });
      }

      if (prompt.includes('/plumbing')) {
        return JSON.stringify({
          company_overview: 'Cascade Plumbing & Drain offers slab leak detection, hydro-jetting, and trenchless sewer repair in Seattle.',
          main_services: ['Slab Leak Detection', 'Hydro-Jetting', 'Trenchless Sewer Repair', 'Tankless Water Heaters'],
          target_audience: 'Seattle residential and commercial property owners',
          business_positioning: 'Specialized diagnostic and trenchless sewer plumbing contractor',
          website_observations: ['Callback-only quote form with no online diagnostic dispatch'],
          operational_challenges: ['Callback delays on urgent leak and sewer inquiries'],
          bottleneck_hypotheses: ['High-margin trenchless sewer jobs lost when callbacks slip'],
          opportunities: ['Urgent leak triage and callback automation'],
          personalization_angles: ['Trenchless sewer & slab leak response workflow in Seattle'],
          recommended_framework: 'B',
          recommended_reason: 'Callback-only quote intake creates revenue leakage on urgent plumbing jobs.',
          verified_facts: ['Seattle WA slab leak & trenchless sewer services', 'Callback-only quote process noted on site'],
          unknown_fields: ['Truck count'],
          business_intelligence: {
            business_model: 'Diagnostic & trenchless plumbing services',
            primary_products_services: ['Slab Leak Detection', 'Trenchless Sewer Repair', 'Tankless Water Heaters'],
            target_customers: 'Seattle homeowners & commercial properties',
            geographical_market: 'Seattle, WA',
            website_structure: 'Homepage, /plumbing/services, /plumbing/book',
            customer_acquisition_methods: ['Callback request form', 'Phone (206) 555-0122'],
            sales_process: 'Urgent inquiry -> callback -> diagnostic camera/leak visit -> repair quote',
            communication_channels: ['Phone', 'Request Callback form'],
            booking_or_appointment_process: 'Callback-only, no instant dispatch scheduler',
            lead_capture_mechanisms: ['Request Callback form'],
            customer_support_approach: 'Dispatch callbacks',
            operational_inefficiencies: ['Manual callback bottleneck on high-ticket sewer diagnostics'],
            revenue_leakage_hypotheses: ['Homeowners with active leaks call the next plumber if callback takes >5 mins'],
          },
          opportunity_discovery: {
            business_goal: 'Book higher-margin trenchless sewer and leak diagnostics faster',
            customer_drop_off_points: ['Wait time on callback-only quote form'],
            faster_communication_value: 'Instant SMS triage captures active-leak callers immediately',
            top_opportunity: 'Replacing callback delays with instant leak/sewer triage & diagnostic dispatch booking',
            top_opportunity_evidence: 'Site explicitly states quotes are callback-only',
            secondary_opportunities: ['Follow-up on unclosed water heater estimates'],
            why_relevant_now: 'High-ticket trenchless jobs depend on immediate homeowner response',
          },
          service_matches: [
            {
              service_name: 'Lead Response & Diagnostic Booking',
              relevance: 'high',
              evidence: 'Callback-only plumbing form',
              rationale: 'Captures urgent slab leak and sewer calls instantly',
            },
          ],
          service_fit_summary: {
            is_good_fit: true,
            recommended_services: ['Lead Response & Diagnostic Booking'],
            poor_fit_reason: '',
          },
          outreach_strategy: {
            strategy_type: 'revenue_leakage_hypothesis',
            angle_summary: 'Stopping revenue leakage on Seattle trenchless sewer and slab leak callback requests',
            why_this_strategy: 'Targets high-ticket diagnostic jobs rather than generic missed calls',
            supporting_evidence: ['Trenchless sewer repair', 'Callback-only quote process'],
            avoid_assumptions: ['Do not mention HVAC or car dealerships'],
          },
          confidence_score: 85,
        });
      }

      if (prompt.includes('/saas')) {
        return JSON.stringify({
          company_overview: 'MetricPulse is a 100% self-serve developer observability SaaS billed online per million spans.',
          main_services: ['Cloud Log & Trace API', 'Self-Serve Developer Billing'],
          target_audience: 'Software engineers via self-serve credit card signup',
          business_positioning: 'Product-led self-serve observability API',
          website_observations: ['Pure self-serve checkout and Slack support, no phone sales or local appointments'],
          operational_challenges: ['Developer onboarding and API doc clarity'],
          bottleneck_hypotheses: ['Self-serve trial activation'],
          opportunities: ['Not aligned with local phone/appointment lead automation'],
          personalization_angles: [],
          recommended_framework: 'A',
          recommended_reason: 'Poor fit for local call/appointment response automation.',
          verified_facts: ['100% self-serve developer SaaS', 'No phone sales team or local field appointments'],
          unknown_fields: ['ARR'],
          business_intelligence: {
            business_model: 'Self-serve developer B2B SaaS',
            primary_products_services: ['Cloud Log & Trace API'],
            target_customers: 'Software developers',
            geographical_market: 'Global online',
            website_structure: 'Homepage, /saas/pricing',
            customer_acquisition_methods: ['Self-serve credit card checkout'],
            sales_process: 'Product-led self-serve signup without sales calls',
            communication_channels: ['Slack community'],
            booking_or_appointment_process: 'None — self-serve checkout only',
            lead_capture_mechanisms: ['API signup'],
            customer_support_approach: 'Community Slack',
            operational_inefficiencies: [],
            revenue_leakage_hypotheses: [],
          },
          opportunity_discovery: {
            business_goal: 'Grow self-serve API usage',
            customer_drop_off_points: ['SDK onboarding'],
            faster_communication_value: 'Low relevance — no phone or appointment sales funnel',
            top_opportunity: 'No strong agency fit detected',
            top_opportunity_evidence: 'Site explicitly states no phone sales team or local appointments',
            secondary_opportunities: [],
            why_relevant_now: 'Poor fit for local service appointment automation',
          },
          service_matches: [
            {
              service_name: 'Speed-to-Lead & Appointment Automation',
              relevance: 'none',
              evidence: '100% self-serve developer SaaS with no phone sales',
              rationale: 'Does not sell via inbound calls or booked appointments',
            },
          ],
          service_fit_summary: {
            is_good_fit: false,
            recommended_services: [],
            poor_fit_reason: '100% self-serve developer SaaS with no inbound phone sales or appointment booking funnel.',
          },
          outreach_strategy: {
            strategy_type: 'curiosity_driven',
            angle_summary: 'Verify whether enterprise custom contracts ever require human follow-up',
            why_this_strategy: 'Low-fit lead requires conservative exploratory question instead of false pitch',
            supporting_evidence: ['Self-serve SaaS pricing'],
            avoid_assumptions: ['Do not pitch missed calls or local appointments'],
          },
          confidence_score: 82,
        });
      }

      // Default HVAC
      return JSON.stringify({
        company_overview: 'Summit Heating & Cooling provides 24/7 emergency AC repair and furnace replacement in Austin, TX.',
        main_services: ['24/7 Emergency AC Repair', 'Furnace Replacement', 'Seasonal Maintenance Plans'],
        target_audience: 'Austin residential homeowners',
        business_positioning: '24/7 rapid-response Austin HVAC contractor',
        website_observations: ['Emergency AC dispatch phone & static quote form'],
        operational_challenges: ['After-hours and peak summer emergency dispatch overflow'],
        bottleneck_hypotheses: ['Unanswered calls during peak Texas summer heatwaves'],
        opportunities: ['24/7 instant AC dispatch intake and maintenance renewal automation'],
        personalization_angles: ['Austin emergency AC dispatch & seasonal tune-up plans'],
        recommended_framework: 'B',
        recommended_reason: '24/7 emergency HVAC demand spikes create overflow call leakage.',
        verified_facts: ['Austin TX residential HVAC', '24/7 Emergency AC Repair and furnace replacement'],
        unknown_fields: ['Service truck count'],
        business_intelligence: {
          business_model: 'Residential HVAC repair, replacement, and maintenance memberships',
          primary_products_services: ['Emergency AC Repair', 'Furnace Replacement', 'Maintenance Plans'],
          target_customers: 'Austin homeowners',
          geographical_market: 'Austin, TX',
          website_structure: 'Homepage, /hvac/services, /hvac/contact',
          customer_acquisition_methods: ['24/7 dispatch phone', 'Emergency AC quote form'],
          sales_process: 'Emergency call/form -> technician dispatch -> repair/replacement proposal',
          communication_channels: ['Phone (512) 555-0111', 'Emergency contact form'],
          booking_or_appointment_process: 'Manual dispatch form',
          lead_capture_mechanisms: ['Request AC Dispatch form'],
          customer_support_approach: '24/7 phone dispatch',
          operational_inefficiencies: ['Peak summer call overflow'],
          revenue_leakage_hypotheses: ['Homeowners with broken AC book the next Austin contractor if dispatch takes too long'],
        },
        opportunity_discovery: {
          business_goal: 'Book emergency AC repairs and maintenance memberships reliably',
          customer_drop_off_points: ['Overflow phone calls and form requests during heatwaves'],
          faster_communication_value: 'Instant dispatch acknowledgment keeps emergency homeowners from calling competitors',
          top_opportunity: 'Capturing after-hours emergency AC requests and converting seasonal maintenance leads automatically',
          top_opportunity_evidence: 'Advertises 24/7 Emergency AC Repair via manual phone/form',
          secondary_opportunities: ['Automated seasonal tune-up reminders'],
          why_relevant_now: 'Texas summer peak demand strains live dispatchers',
        },
        service_matches: [
          {
            service_name: '24/7 Lead Response Automation',
            relevance: 'high',
            evidence: '24/7 Emergency AC Repair dispatch line and quote form',
            rationale: 'Responds instantly when dispatch lines are busy',
          },
        ],
        service_fit_summary: {
          is_good_fit: true,
          recommended_services: ['24/7 Lead Response Automation'],
          poor_fit_reason: '',
        },
        outreach_strategy: {
          strategy_type: 'lead_response_optimization',
          angle_summary: 'Keeping Austin homeowners with broken AC from calling the next shop during peak dispatch',
          why_this_strategy: 'Aligned to 24/7 emergency AC dispatch model',
          supporting_evidence: ['24/7 Emergency AC Repair in Austin, TX'],
          avoid_assumptions: ['Do not invent specific call numbers'],
        },
        confidence_score: 88,
      });
    }

    // 2. Copywriter agent: simulate template-swap first attempt on Dealership & repetition on second lead
    if (agentSlug === 'copywriter' || operation === 'copywriting_variations') {
      const firstNameMatch = prompt.match(/First Name:\s*([^\n\r]+)/);
      const rawFirst = (firstNameMatch?.[1] || '').trim();
      const hasFirstName = rawFirst.length > 0 && !rawFirst.includes('[MISSING');
      const firstName = hasFirstName ? rawFirst : '';
      const companyMatch = prompt.match(/Company Name:\s*([^\n\r]+)/);
      const company = (companyMatch?.[1] || 'your team').trim();

      if (company.includes('Crestline Auto Group')) {
        dealershipCopyAttempt++;
        if (dealershipCopyAttempt === 1) {
          // Deliberately emit mismatched HVAC missed-call template to prove QC catches it & triggers strategy pivot!
          return JSON.stringify({
            variations: [
              {
                variant_code: 'A',
                angle_name: 'HVAC Template Mistake',
                chosen_strategy: 'lead_response_optimization',
                subject: `quick question, ${firstName}`,
                body: `Hi ${firstName},\n\nQuick question about ${company}. When homeowners have a broken AC or furnace emergency dispatch call and hit voicemail, do your HVAC technicians lose those repair jobs?\n\nHappy to share a short video.\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
              },
              {
                variant_code: 'B',
                angle_name: 'HVAC Dispatch Angle',
                chosen_strategy: 'lead_response_optimization',
                subject: `${company} dispatch question`,
                body: `Hi ${firstName},\n\nI noticed ${company} handles emergency AC repair. Many HVAC shops lose after-hours calls.\n\nCan I send over a 60-second walkthrough?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
              },
              {
                variant_code: 'C',
                angle_name: 'HVAC Short Note',
                chosen_strategy: 'lead_response_optimization',
                subject: `question for ${firstName}`,
                body: `Hi ${firstName},\n\nSaw ${company} online — are missed HVAC calls costing you weekend jobs?\n\nWorth a quick look?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
              },
            ],
          });
        }
        // Attempt 2: pivoted dealership-specific strategy!
        return JSON.stringify({
          variations: [
            {
              variant_code: 'A',
              angle_name: 'Showroom Test-Drive Conversion',
              chosen_strategy: 'appointment_conversion',
              subject: `${firstName}, quick note on ${company} vehicle inquiries`,
              body: `Hi ${firstName},\n\nChecked ${company}'s Dallas truck and SUV inventory page and saw shoppers use your Check Vehicle Availability form before booking a showroom visit.\n\nWhen buyers compare 3 lots at once, instant availability confirmation and test-drive scheduling turn more web inquiries into showroom walks.\n\nOpen to a 90-second example built for ${company}?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
            },
            {
              variant_code: 'B',
              angle_name: 'Dallas Financing Lead Speed',
              chosen_strategy: 'appointment_conversion',
              subject: `test-drive booking at ${company}`,
              body: `Hi ${firstName},\n\nSaw ${company} offers online financing across 180+ pre-owned vehicles in Dallas.\n\nAutomated SMS follow-up on availability checks locks in showroom appointments before buyers visit another lot.\n\nWorth sending a quick walkthrough?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
            },
            {
              variant_code: 'C',
              angle_name: 'Trade-In & Showroom Flow',
              chosen_strategy: 'appointment_conversion',
              subject: `question for ${firstName}`,
              body: `Hi ${firstName},\n\nNoticed ${company}'s Dallas inventory and trade-in desk rely on manual callbacks from the availability form.\n\nHappy to share how dealerships confirm showroom visits automatically in under a minute.\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
            },
          ],
        });
      }

      if (company.includes('Harborview')) {
        repeatCopyAttempt++;
        if (repeatCopyAttempt === 1 && prompt.includes('RECENT CAMPAIGN EMAILS TO OTHER LEADS')) {
          // Deliberately repeat the previous lead's opening and structure to trigger anti-repetition QC gate!
          return JSON.stringify({
            variations: [
              {
                variant_code: 'A',
                angle_name: 'Repeated Draft',
                chosen_strategy: 'customer_experience_improvement',
                subject: `${firstName}, quick note on ${company} inquiries`,
                body: `Hi ${firstName},\n\nChecked ${company}'s Dallas truck and SUV inventory page and saw shoppers use your Check Vehicle Availability form before booking a showroom visit.\n\nWhen buyers compare 3 lots at once, instant availability confirmation and scheduling turn more web inquiries into booked visits.\n\nOpen to a 90-second example built for ${company}?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
              },
              {
                variant_code: 'B',
                angle_name: 'Repeated Draft B',
                chosen_strategy: 'customer_experience_improvement',
                subject: `question for ${firstName}`,
                body: `Hi ${firstName},\n\nChecked ${company}'s Dallas truck and SUV inventory page and saw shoppers use your Check Vehicle Availability form before booking a showroom visit.\n\nWhen buyers compare 3 lots at once, instant availability confirmation and scheduling turn more web inquiries into booked visits.\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
              },
            ],
          });
        }
        return JSON.stringify({
          variations: [
            {
              variant_code: 'A',
              angle_name: 'Cosmetic Consult Intake',
              chosen_strategy: 'customer_experience_improvement',
              subject: `${firstName}, Tampa Invisalign consult requests`,
              body: `Hi ${firstName},\n\nNoticed ${company} promotes Invisalign and dental implants in Tampa with a manual patient appointment request form.\n\nGiving prospective cosmetic patients immediate SMS slot confirmation removes front-desk callback lag so fewer consultations go elsewhere.\n\nCan I send a brief example tailored to ${company}?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
            },
            {
              variant_code: 'B',
              angle_name: 'New Patient Flow',
              chosen_strategy: 'specific_service_introduction',
              subject: `patient booking at ${company}`,
              body: `Hi ${firstName},\n\nSaw ${company}'s Tampa cosmetic dentistry treatments rely on front-desk callbacks for new patient requests.\n\nAutomated consult scheduling frees up your reception desk while confirming high-value implant evaluations faster.\n\nOpen to a 60-second demo?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
            },
          ],
        });
      }

      // Generic clean personalized fallback for non-website / other leads
      const greetLine = hasFirstName ? `Hi ${firstName},\n\n` : '';
      return JSON.stringify({
        variations: [
          {
            variant_code: 'A',
            angle_name: 'Direct Business Observation',
            chosen_strategy: 'direct_proposition',
            subject: hasFirstName ? `${firstName}, quick question on ${company}` : `quick question on ${company}`,
            body: `${greetLine}Reaching out regarding ${company}'s inbound customer inquiries and scheduling workflow.\n\nWe help local service businesses respond to incoming prospects in under a minute so fewer inquiries drop off before booking.\n\nOpen to a quick 60-second overview?\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
          },
          {
            variant_code: 'B',
            angle_name: 'Curiosity Inquiry',
            chosen_strategy: 'curiosity_driven',
            subject: hasFirstName ? `question for ${firstName}` : `question on ${company} inquiries`,
            body: `${greetLine}How does ${company} currently handle inbound estimate requests when your team is tied up with clients?\n\nHappy to share a short example if useful.\n\nBest,\nNoman\nGLIDE Media\n\nReply STOP to unsubscribe.`,
          },
        ],
      });
    }

    // 3. Quality Control agent: return clean structured JSON so deterministic anti-generic/repetition layer can also inspect
    if (agentSlug === 'quality_control' || operation === 'quality_control_score') {
      return JSON.stringify({
        selected_variation_index: 1,
        decision_rationale: 'Highest relevance and factual alignment.',
        evaluations: [
          {
            variation_index: 1,
            score: 90,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Grounded in observed website facts.',
            breakdown: {
              personalization: 90,
              research_accuracy: 92,
              relevance: 90,
              natural_language: 88,
              subject_quality: 88,
              clarity: 90,
              value_proposition: 88,
              cta_quality: 88,
              spam_risk_safety: 95,
              compliance: 95,
              evidence_accuracy: 90,
              opportunity_relevance: 90,
              opening_quality: 88,
              generic_risk_score: 12,
              repetition_risk_score: 10,
              chosen_strategy: 'autonomous_match',
            },
          },
          {
            variation_index: 2,
            score: 86,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Solid secondary variation.',
            breakdown: {
              personalization: 86,
              research_accuracy: 88,
              relevance: 85,
              natural_language: 86,
              subject_quality: 85,
              clarity: 88,
              value_proposition: 85,
              cta_quality: 86,
              spam_risk_safety: 94,
              compliance: 95,
              evidence_accuracy: 85,
              opportunity_relevance: 84,
              opening_quality: 84,
              generic_risk_score: 18,
              repetition_risk_score: 14,
              chosen_strategy: 'autonomous_match',
            },
          },
          {
            variation_index: 3,
            score: 84,
            compliance_passed: true,
            issues: [],
            evaluation_notes: 'Concise third option.',
            breakdown: {
              personalization: 84,
              research_accuracy: 85,
              relevance: 84,
              natural_language: 85,
              subject_quality: 84,
              clarity: 85,
              value_proposition: 84,
              cta_quality: 84,
              spam_risk_safety: 92,
              compliance: 95,
              evidence_accuracy: 84,
              opportunity_relevance: 82,
              opening_quality: 82,
              generic_risk_score: 20,
              repetition_risk_score: 15,
              chosen_strategy: 'autonomous_match',
            },
          },
        ],
      });
    }

    if (agentSlug === 'reply_classifier' || operation === 'reply_classification') {
      if (/out of office|auto-?reply|automatic reply|returning/i.test(prompt)) {
        return JSON.stringify({
          classification: 'Out of office',
          confidence: 0.96,
          reason: 'Automated out-of-office notice.',
        });
      }
      return JSON.stringify({
        classification: 'Interested',
        confidence: 0.95,
        reason: 'Prospect asked to discuss next steps.',
      });
    }

    return '{}';
  });

  let serverHandle: { proc: ChildProcess; stop: () => Promise<void> } | null = null;

  try {
    // =========================================================
    // TEST 1: Multi-industry autonomous business intelligence (5 + 1 poor-fit SaaS)
    // =========================================================
    const { org } = await db.createOrganizationWithOwner({
      orgName: 'Intel Audit Org',
      fullName: 'Audit Owner',
      email: 'owner@intelaudit.local',
      passwordHash: hashPassword('StrongPass123!'),
    });
    await db.createGeminiKey(org.id, {
      name: 'Test Key',
      provider: 'gemini',
      base_url: '',
      default_model: 'gemini-2.5-flash',
      key_enc: encryptSecret('test-key-intel-123'),
      key_hint: 'test-...123',
      key_fingerprint: 'fp_intel_test',
      google_cloud_project: 'intel-proj',
    });

    const industrySpecs = [
      { key: 'hvac', first: 'Travis', last: 'Reed', email: 'travis@summithvac.test', company: 'Summit Heating & Cooling', industry: 'HVAC', url: `${siteBaseUrl}/hvac` },
      { key: 'plumbing', first: 'Laura', last: 'Chen', email: 'laura@cascadeplumb.test', company: 'Cascade Plumbing & Drain', industry: 'Plumbing', url: `${siteBaseUrl}/plumbing` },
      { key: 'dealership', first: 'Jordan', last: 'Miles', email: 'jordan@crestlineauto.test', company: 'Crestline Auto Group', industry: 'Car Dealership', url: `${siteBaseUrl}/dealership` },
      { key: 'roofing', first: 'Derek', last: 'Cole', email: 'derek@ironcladroof.test', company: 'Ironclad Roofing & Storm Restoration', industry: 'Roofing', url: `${siteBaseUrl}/roofing` },
      { key: 'dental', first: 'Elena', last: 'Vargas', email: 'elena@harborviewdental.test', company: 'Harborview Family & Cosmetic Dentistry', industry: 'Dental', url: `${siteBaseUrl}/dental` },
      { key: 'saas', first: 'Nora', last: 'Kerr', email: 'nora@metricpulse.test', company: 'MetricPulse API', industry: 'Developer SaaS', url: `${siteBaseUrl}/saas` },
    ];

    const leadMap = new Map<string, Awaited<ReturnType<typeof db.createLead>>['lead']>();
    const strategyTypes = new Set<string>();
    const topOpportunities = new Set<string>();

    for (const spec of industrySpecs) {
      const { lead } = await db.createLead(org.id, {
        first_name: spec.first,
        last_name: spec.last,
        email: spec.email,
        company_name: spec.company,
        job_title: 'Owner',
        website: spec.url,
        industry: spec.industry,
        location: 'USA',
        country: 'US',
        timezone: 'America/Chicago',
      });
      leadMap.set(spec.key, lead);
      const { research: report } = await researchLeadWebsiteWithMeta(org.id, lead.id, { researchDepth: 'standard' });
      await db.upsertLeadResearch(org.id, lead.id, report);
      await db.updateLead(org.id, lead.id, { research_status: 'completed' });

      assert(report.business_intelligence, `${spec.key}: missing business_intelligence`);
      assert(report.opportunity_discovery, `${spec.key}: missing opportunity_discovery`);
      assert(Array.isArray(report.service_matches) && report.service_matches.length > 0, `${spec.key}: missing service_matches`);
      assert(report.service_fit_summary, `${spec.key}: missing service_fit_summary`);
      assert(report.outreach_strategy?.strategy_type, `${spec.key}: missing outreach_strategy`);
      assert.equal(report.research_sufficiency?.can_personalize_safely, true, `${spec.key}: should be sufficient`);
      strategyTypes.add(report.outreach_strategy!.strategy_type);
      topOpportunities.add(report.opportunity_discovery!.top_opportunity);

      if (spec.key === 'saas') {
        assert.equal(report.service_fit_summary!.is_good_fit, false, 'Self-serve developer SaaS must honestly be marked poor fit');
        assert(report.service_fit_summary!.poor_fit_reason.length > 10, 'Poor-fit rationale must be populated');
      } else {
        assert.equal(report.service_fit_summary!.is_good_fit, true, `${spec.key}: should be good fit`);
      }
    }
    assert(strategyTypes.size >= 4, `Expected diverse outreach strategies across industries, got ${Array.from(strategyTypes).join(', ')}`);
    assert(topOpportunities.size === 6, 'Each industry must receive a distinct top_opportunity');
    console.log('[PASS] 1. Autonomous multi-industry business intelligence, opportunity discovery & poor-fit honesty verified');

    // =========================================================
    // TEST 2: QC Template-Swap Detection, Repetition Detection & Strategy Pivot Regeneration
    // =========================================================
    const mailbox = await db.createMailbox(org.id, {
      email: 'outreach@glide.test',
      display_name: 'Noman at GLIDE',
      smtp_host: 'smtp.test.local',
      smtp_port: 465,
      smtp_user: 'outreach@glide.test',
      smtp_pass_enc: encryptSecret('smtp-pass'),
      imap_host: 'imap.test.local',
      imap_port: 993,
      imap_user: 'outreach@glide.test',
      imap_pass_enc: encryptSecret('imap-pass'),
      daily_limit: 50,
      is_enabled: true,
      health_status: 'healthy',
      last_checked_at: null,
      last_error: '',
    });
    const campaign = await db.createCampaign(org.id, {
      name: 'Multi-Industry Intelligence Campaign',
      target_audience: 'Multi-industry service businesses',
      selected_services: ['Speed-to-Lead Automation', 'Appointment Conversion'],
      daily_limit: 50,
      sending_days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      start_time: '00:00',
      end_time: '23:59',
      timezone: 'UTC',
      mailbox_ids: [mailbox.id],
      track_opens: true,
      ab_testing_mode: 'auto_ai_decide',
      autonomous_approval: true,
      min_quality_score: 75,
      max_regeneration_attempts: 2,
      variation_count: 3,
      auto_send: true,
    });

    const dealerLead = leadMap.get('dealership')!;
    const dentalLead = leadMap.get('dental')!;
    const { record: clDealer } = await db.addLeadToCampaign(org.id, campaign.id, dealerLead.id);
    const { record: clDental } = await db.addLeadToCampaign(org.id, campaign.id, dentalLead.id);
    await db.updateCampaignLead(org.id, clDealer.id, { assigned_mailbox_id: mailbox.id });
    await db.updateCampaignLead(org.id, clDental.id, { assigned_mailbox_id: mailbox.id });
    await db.updateCampaign(org.id, campaign.id, { status: 'active' });

    await generateStepForCampaignLead(org.id, campaign.id, clDealer.id, 1, true, new Date());
    assert.equal(dealershipCopyAttempt, 2, 'Dealership must reject attempt 1 HVAC template swap and succeed on pivoted attempt 2');

    const dealerEmails = await db.listScheduledEmails(org.id, campaign.id);
    const dealerEmail = dealerEmails.find((s) => s.lead_id === dealerLead.id);
    assert(dealerEmail, 'Dealer scheduled email must exist');
    assert(dealerEmail.body.startsWith('Hi Jordan,'), 'Greeting must preserve exact DB first_name "Jordan"');
    assert(/showroom|vehicle|inventory|test-drive|dallas/i.test(dealerEmail.body), 'Pivoted dealership email must reflect dealership context');
    assert(!/hvac|furnace/i.test(dealerEmail.body), 'Pivoted dealership email must NOT contain HVAC template wording');

    await generateStepForCampaignLead(org.id, campaign.id, clDental.id, 1, true, new Date());
    assert.equal(repeatCopyAttempt, 2, 'Dental lead must detect cross-lead campaign repetition on attempt 1 and regenerate on attempt 2');

    const allCampEmails = await db.listScheduledEmails(org.id, campaign.id);
    const dentalEmail = allCampEmails.find((s) => s.lead_id === dentalLead.id);
    assert(dentalEmail, 'Dental scheduled email must exist');
    assert(dentalEmail.body.startsWith('Hi Elena,'), 'Greeting must preserve exact DB first_name "Elena"');
    assert(/invisalign|dental|implant|tampa|patient/i.test(dentalEmail.body), 'Dental email must reflect dental clinic context');
    console.log('[PASS] 2. Template-swap & cross-lead repetition detection with strategy-pivot regeneration verified');

    // =========================================================
    // TEST 3: Research Dependency Gate & Missing-Name Gate
    // =========================================================
    const { lead: thinLead } = await db.createLead(org.id, {
      first_name: 'Sam',
      last_name: 'Park',
      email: 'sam@thinparked.test',
      company_name: 'Parked Biz',
      website: `${siteBaseUrl}/thin`,
      industry: 'Services',
      timezone: 'UTC',
    });
    const { research: thinReport } = await researchLeadWebsiteWithMeta(org.id, thinLead.id, { researchDepth: 'fast' });
    await db.upsertLeadResearch(org.id, thinLead.id, thinReport);
    await db.updateLead(org.id, thinLead.id, { research_status: 'completed' });
    assert.equal(thinReport.research_sufficiency?.can_personalize_safely, false, 'Thin coming-soon site must fail sufficiency check');
    const { record: clThin } = await db.addLeadToCampaign(org.id, campaign.id, thinLead.id);
    await generateStepForCampaignLead(org.id, campaign.id, clThin.id, 1, true, new Date());
    const clThinAfter = await db.getCampaignLead(org.id, clThin.id);
    assert.equal(clThinAfter?.status, 'needs_attention', 'Website lead with insufficient research must be blocked by Research Dependency Gate');
    assert(/insufficient_research/i.test(clThinAfter?.attention_reason || ''), 'Attention reason must mention insufficient_research');

    const { lead: noSiteLead } = await db.createLead(org.id, {
      first_name: 'Maya',
      last_name: 'Lin',
      email: 'maya@nowebsite.test',
      company_name: 'Lin Home Solutions',
      website: '',
      industry: 'Home Services',
      timezone: 'UTC',
    });
    const { record: clNoSite } = await db.addLeadToCampaign(org.id, campaign.id, noSiteLead.id);
    await generateStepForCampaignLead(org.id, campaign.id, clNoSite.id, 1, true, new Date());
    const noSiteEmails = await db.listScheduledEmailsForCampaignLead(org.id, clNoSite.id);
    assert(noSiteEmails.length >= 1, 'Lead without website URL must generate safely without website claims');

    const { lead: missingNameLead } = await db.createLead(org.id, {
      first_name: '',
      last_name: '',
      email: 'info@noname.test',
      company_name: 'NoName Co',
      website: '',
      industry: 'Services',
      timezone: 'UTC',
    });
    const { record: clMissingName } = await db.addLeadToCampaign(org.id, campaign.id, missingNameLead.id);
    await generateStepForCampaignLead(org.id, campaign.id, clMissingName.id, 1, true, new Date());
    const missingNameLogs = await db.listActivityLogs(org.id, 50);
    assert(
      missingNameLogs.some((l) => l.entity_id === missingNameLead.id && l.action === 'missing_first_name'),
      'Missing first_name must emit missing_first_name warning log'
    );
    const missingNameVars = await db.listEmailVariations(org.id, clMissingName.id);
    assert(missingNameVars.length >= 1, 'Missing first_name lead variations should be saved with flag rather than invented name');
    for (const v of missingNameVars) {
      assert(!/^\s*(?:hi|hello|dear)\s+(?:there|alex|friend)\b/i.test(v.body), 'Must never fabricate or use generic greeting when first_name is missing');
      assert(!/\[first\s*name\]/i.test(v.body), 'Must never emit [FirstName] placeholder');
      assert(v.evaluation_notes.includes('Missing DB first_name flagged'), 'QC notes must flag missing DB first_name');
    }
    console.log('[PASS] 3. Research Dependency Gate, no-website safe path & missing-first-name protection verified');

    // =========================================================
    // TEST 4: SMTP Acceptance vs Delivery, Link Click Tracking & IMAP Reply/OOO/Bounce
    // =========================================================
    const sentPayloads: Array<{ to: string; subject: string; html?: string; text?: string; messageId: string }> = [];
    setDryRunMailSink((p) => sentPayloads.push(p));

    // Make dealerEmail & dentalEmail due immediately and include a link in dealerEmail body
    await db.updateScheduledEmail(dealerEmail.id, {
      scheduled_for_utc: new Date(Date.now() - 60_000).toISOString(),
      body: `${dealerEmail.body}\n\nCase study: https://glidemedia.example/dealership-case`,
    });
    await db.updateScheduledEmail(dentalEmail.id, {
      scheduled_for_utc: new Date(Date.now() - 60_000).toISOString(),
    });

    const processedSends = await processDueEmails(new Date());
    assert(processedSends >= 2, `Expected >=2 dry-run SMTP sends, got ${processedSends}`);

    const dealerSentRow = await db.findScheduledEmailById(dealerEmail.id);
    const dentalSentRow = await db.findScheduledEmailById(dentalEmail.id);
    assert(dealerSentRow?.sent_snapshot?.message_id, 'Dealer sent_snapshot must capture Message-ID');
    assert(dentalSentRow?.sent_snapshot?.message_id, 'Dental sent_snapshot must capture Message-ID');

    const dealerPayload = sentPayloads.find((p) => p.to === dealerLead.email);
    assert(dealerPayload?.html, 'SMTP HTML body must be generated');
    assert(dealerPayload.html.includes('/api/track/open/'), 'Open tracking pixel URL must be embedded when track_opens=true');
    assert(dealerPayload.html.includes('/api/track/click/'), 'HTTP link must be rewritten to signed /api/track/click/:token');
    assert(!dealerPayload.html.includes('?url='), 'Must NOT use raw ?url= open-redirect tracking');

    // Check DB events right after send: accepted exists, delivered is 0!
    const dealerEventsAfterSend = await db.listEmailEventsForCampaign(org.id, campaign.id, 100);
    const acceptedForDealer = dealerEventsAfterSend.filter((e) => e.scheduled_email_id === dealerEmail.id && e.event_type === 'accepted');
    const deliveredForDealer = dealerEventsAfterSend.filter((e) => e.scheduled_email_id === dealerEmail.id && e.event_type === 'delivered');
    assert.equal(acceptedForDealer.length, 1, 'SMTP 250 must record event_type=accepted');
    assert.equal(deliveredForDealer.length, 0, 'SMTP acceptance must NOT fabricate confirmed delivered');

    // Advance dealer & dental to pending Step 2 so we can test OOO NOT stopping vs human reply stopping!
    const step2Dealer = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campaign.id,
      campaign_lead_id: clDealer.id,
      lead_id: dealerLead.id,
      mailbox_id: mailbox.id,
      step_number: 2,
      variant_code: 'A',
      framework_name: 'appointment_conversion',
      subject: 'Re: test-drive booking',
      body: 'Hi Jordan,\n\nQuick follow-up.',
      scheduled_for_utc: new Date(Date.now() + 86_400_000).toISOString(),
      status: 'pending',
      idempotency_key: `step2-dealer-${Date.now()}`,
      unsubscribe_token: `unsub-dealer-s2-${Date.now()}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    const step2Dental = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campaign.id,
      campaign_lead_id: clDental.id,
      lead_id: dentalLead.id,
      mailbox_id: mailbox.id,
      step_number: 2,
      variant_code: 'A',
      framework_name: 'customer_experience_improvement',
      subject: 'Re: Tampa consult requests',
      body: 'Hi Elena,\n\nQuick follow-up.',
      scheduled_for_utc: new Date(Date.now() + 86_400_000).toISOString(),
      status: 'pending',
      idempotency_key: `step2-dental-${Date.now()}`,
      unsubscribe_token: `unsub-dental-s2-${Date.now()}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: '',
      sent_at: null,
    });
    assert(step2Dealer && step2Dental, 'Step 2 scheduled emails must be created');

    // 4a. OOO auto-reply on Dental lead -> must classify 'Out of office', record 'auto_replied', and NOT cancel Step 2!
    const oooResult = await processInboundImapMessage(org.id, mailbox, {
      messageId: `<ooo-${Date.now()}@harborviewdental.test>`,
      fromAddress: dentalLead.email,
      fromName: 'Elena Vargas',
      subject: 'Automatic reply: Out of Office',
      bodyText: 'I am out of office until next Monday with limited email access.',
      inReplyTo: dentalSentRow.sent_snapshot.message_id,
      references: [dentalSentRow.sent_snapshot.message_id],
      headers: { 'auto-submitted': 'auto-replied', 'x-autoreply': 'yes' },
      receivedAt: new Date().toISOString(),
    });
    assert.equal(oooResult.ingested, true);
    assert.equal(oooResult.classification, 'Out of office');
    assert.equal(oooResult.eventType, 'auto_replied');
    assert.equal(oooResult.scheduledEmailId, dentalSentRow.id);

    const step2DentalAfterOoo = await db.findScheduledEmailById(step2Dental.id);
    assert.equal(step2DentalAfterOoo?.status, 'pending', 'OOO auto-reply must NOT cancel pending Step 2 follow-up');

    // 4b. Human reply on Dealership lead -> must associate exact scheduled_email_id + step 1, record 'replied', and cancel Step 2!
    const humanResult = await processInboundImapMessage(org.id, mailbox, {
      messageId: `<human-${Date.now()}@crestlineauto.test>`,
      fromAddress: dealerLead.email,
      fromName: 'Jordan Miles',
      subject: `Re: ${dealerSentRow.subject}`,
      bodyText: 'Yes, send over that 90-second example for our Dallas showroom team.',
      inReplyTo: dealerSentRow.sent_snapshot.message_id,
      references: [dealerSentRow.sent_snapshot.message_id],
      headers: {},
      receivedAt: new Date().toISOString(),
    });
    assert.equal(humanResult.ingested, true);
    assert.equal(humanResult.eventType, 'replied');
    assert.equal(humanResult.scheduledEmailId, dealerSentRow.id);
    assert.equal(humanResult.emailStep, 1);

    const step2DealerAfterHuman = await db.findScheduledEmailById(step2Dealer.id);
    assert.equal(step2DealerAfterHuman?.status, 'cancelled', 'Human reply must cancel pending Step 2 follow-up');

    // 4c. Soft bounce 4.2.0 on noSiteLead vs Hard bounce 5.1.1 on roofing lead + DSN 2.0.0 delivery
    const roofingLead = leadMap.get('roofing')!;
    const { record: clRoof } = await db.addLeadToCampaign(org.id, campaign.id, roofingLead.id);
    const roofSent = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campaign.id,
      campaign_lead_id: clRoof.id,
      lead_id: roofingLead.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'operational_opportunity',
      subject: 'Denver hail inspections',
      body: 'Hi Derek,\n\nTest.',
      scheduled_for_utc: new Date(Date.now() - 10_000).toISOString(),
      status: 'sent',
      sent_at: new Date().toISOString(),
      idempotency_key: `roof-s1-${Date.now()}`,
      unsubscribe_token: `unsub-roof-s1-${Date.now()}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<roof-msg-${Date.now()}@glide.test>`,
      sent_snapshot: {
        subject: 'Denver hail inspections',
        body: 'Hi Derek,\n\nTest.',
        mailbox_email: mailbox.email,
        sent_at: new Date().toISOString(),
        variant_code: 'A',
        message_id: `<roof-msg-${Date.now()}@glide.test>`,
      },
    });
    const noSiteSent = await db.createScheduledEmail({
      organization_id: org.id,
      campaign_id: campaign.id,
      campaign_lead_id: clNoSite.id,
      lead_id: noSiteLead.id,
      mailbox_id: mailbox.id,
      step_number: 1,
      variant_code: 'A',
      framework_name: 'direct_proposition',
      subject: 'Lin Home Solutions',
      body: 'Hi Maya,\n\nTest.',
      scheduled_for_utc: new Date(Date.now() - 10_000).toISOString(),
      status: 'sent',
      sent_at: new Date().toISOString(),
      idempotency_key: `nosite-s1-${Date.now()}`,
      unsubscribe_token: `unsub-nosite-s1-${Date.now()}`,
      retry_count: 0,
      next_retry_at: null,
      last_error: '',
      message_id: `<nosite-msg-${Date.now()}@glide.test>`,
      sent_snapshot: {
        subject: 'Lin Home Solutions',
        body: 'Hi Maya,\n\nTest.',
        mailbox_email: mailbox.email,
        sent_at: new Date().toISOString(),
        variant_code: 'A',
        message_id: `<nosite-msg-${Date.now()}@glide.test>`,
      },
    });
    assert(roofSent && noSiteSent, 'Roof and noSite synthetic sent rows must exist');

    const softBounceRes = await processInboundImapMessage(org.id, mailbox, {
      messageId: `<softb-${Date.now()}@mailer.local>`,
      fromAddress: 'MAILER-DAEMON@mx.test.local',
      fromName: 'Mail Delivery Subsystem',
      subject: 'Delayed Mail (still being retried)',
      bodyText: `Delivery temporarily deferred for ${noSiteLead.email}\nDiagnostic-Code: smtp; 451 4.2.0 Mailbox busy`,
      inReplyTo: noSiteSent.sent_snapshot!.message_id,
      references: [noSiteSent.sent_snapshot!.message_id],
      headers: { 'content-type': 'multipart/report; report-type=delivery-status' },
      receivedAt: new Date().toISOString(),
    });
    assert.equal(softBounceRes.eventType, 'soft_bounced');
    const noSiteLeadAfterSoft = await db.getLead(org.id, noSiteLead.id);
    assert.notEqual(noSiteLeadAfterSoft?.outreach_status, 'bounced', '4.2.0 soft bounce must NOT permanently suppress lead');

    const hardBounceRes = await processInboundImapMessage(org.id, mailbox, {
      messageId: `<hardb-${Date.now()}@mailer.local>`,
      fromAddress: 'MAILER-DAEMON@mx.test.local',
      fromName: 'Mail Delivery Subsystem',
      subject: 'Undelivered Mail Returned to Sender',
      bodyText: `Final-Recipient: rfc822; ${roofingLead.email}\nStatus: 5.1.1\n550 5.1.1 The email account that you tried to reach does not exist.`,
      inReplyTo: roofSent.sent_snapshot!.message_id,
      references: [roofSent.sent_snapshot!.message_id],
      headers: { 'content-type': 'multipart/report; report-type=delivery-status' },
      receivedAt: new Date().toISOString(),
    });
    assert.equal(hardBounceRes.eventType, 'bounced');
    const roofLeadAfterHard = await db.getLead(org.id, roofingLead.id);
    assert.equal(roofLeadAfterHard?.outreach_status, 'bounced', '5.1.1 hard bounce must mark lead bounced');
    assert.equal(await db.isSuppressed(org.id, roofingLead.email), true, '5.1.1 hard bounce must globally suppress lead');

    await checkCampaignCompletion(org.id, campaign.id);
    console.log('[PASS] 4. SMTP acceptance, IMAP thread association, OOO non-stop separation & 4.x/5.x bounce handling verified');

    // =========================================================
    // TEST 5: Live HTTP + WebSocket Server: Pixel, Click Tracking, Webhooks & Live Analytics
    // =========================================================
    checkpointSqlite();
    fs.copyFileSync(dbPathDirect, dbPathHttp);
    const port = await getFreePort();
    const httpBaseUrl = `http://127.0.0.1:${port}`;
    serverHandle = spawnGlideServer({
      PORT: String(port),
      GLIDE_DB_PATH: dbPathHttp,
      GLIDE_TEST_MODE: '1',
      GLIDE_FORCE_CALIBRATION: '1',
      GLIDE_SMTP_DRY_RUN: '1',
      ENCRYPTION_KEY: encKey,
      SESSION_SECRET: sessSecret,
      EMAIL_WEBHOOK_SECRET: webhookSecret,
      APP_URL: httpBaseUrl,
    });
    await waitForHealth(httpBaseUrl);

    const loginRes = await fetch(`${httpBaseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@intelaudit.local', password: 'StrongPass123!' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = (await loginRes.json()) as { token: string };
    const authHeaders = { Authorization: `Bearer ${loginData.token}`, 'Content-Type': 'application/json' };

    // Connect live WebSocket client & verify disconnect -> reconnect cycle
    const receivedWsEvents: Array<{ event: string; payload: unknown }> = [];
    const openWs = () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(loginData.token)}`);
        const timer = setTimeout(() => reject(new Error('WS connect timeout')), 5000);
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as { event: string; payload: unknown };
          receivedWsEvents.push(msg);
          if (msg.event === 'ws:connected') {
            clearTimeout(timer);
            resolve(ws);
          }
        });
        ws.on('error', reject);
      });

    const ws1 = await openWs();
    ws1.close();
    const ws2 = await openWs();
    assert(receivedWsEvents.filter((e) => e.event === 'ws:connected').length >= 2, 'WS reconnect must re-emit ws:connected');

    // Extract signed open token and signed click token from dealerPayload.html
    const openMatch = dealerPayload.html.match(/\/api\/track\/open\/([^\s"'>]+)\.png/);
    const clickMatch = dealerPayload.html.match(/\/api\/track\/click\/([^\s"'>]+)/);
    assert(openMatch && clickMatch, 'Signed open and click URLs must be present in sent HTML');

    // Hit open pixel with normal browser UA -> recorded as non-automated unique open
    const openRes1 = await fetch(`${httpBaseUrl}/api/track/open/${openMatch[1]}.png`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36' },
    });
    assert.equal(openRes1.status, 200);
    assert.equal(openRes1.headers.get('content-type'), 'image/png');

    // Tampered click token must return 400 and NEVER open-redirect
    const tamperedClick = await fetch(`${httpBaseUrl}/api/track/click/tampered.invalid`, { redirect: 'manual' });
    assert.equal(tamperedClick.status, 400);
    const openRedirectAttempt = await fetch(`${httpBaseUrl}/api/track/click/${clickMatch[1]}?url=https://evil.example`, {
      redirect: 'manual',
    });
    assert.equal(openRedirectAttempt.status, 302);
    assert.equal(
      openRedirectAttempt.headers.get('location'),
      'https://glidemedia.example/dealership-case',
      'Click redirect MUST resolve strictly from server-side tracked_links table, ignoring ?url='
    );

    // Hit open pixel with Apple MPP proxy UA after waiting? (Verify proxy token directly via second email open token!)
    const dentalSentPayload = sentPayloads.find((p) => p.to === dentalLead.email);
    const dentalOpenMatch = dentalSentPayload?.html?.match(/\/api\/track\/open\/([^\s"'>]+)\.png/);
    assert(dentalOpenMatch);
    const mppOpenRes = await fetch(`${httpBaseUrl}/api/track/open/${dentalOpenMatch[1]}.png`, {
      headers: { 'User-Agent': 'AppleImageProxy/1.0 (Mail Privacy Protection)' },
    });
    assert.equal(mppOpenRes.status, 200);

    // Webhook security + idempotency + confirmed delivery
    const badWebhook = await fetch(`${httpBaseUrl}/api/webhooks/email/sendgrid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-secret' },
      body: JSON.stringify({ event_type: 'delivered', scheduled_email_id: dealerEmail.id }),
    });
    assert.equal(badWebhook.status, 401, 'Invalid webhook auth must be rejected with 401');

    const webhookBody = JSON.stringify({
      event_id: 'sg-evt-delivered-001',
      event_type: 'delivered',
      scheduled_email_id: dealerEmail.id,
      email: dealerLead.email,
      occurred_at: new Date().toISOString(),
    });
    const sig = crypto.createHmac('sha256', webhookSecret).update(webhookBody).digest('hex');
    const goodWebhook = await fetch(`${httpBaseUrl}/api/webhooks/email/sendgrid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-webhook-signature': `sha256=${sig}` },
      body: webhookBody,
    });
    assert.equal(goodWebhook.status, 200);
    const goodWebhookJson = (await goodWebhook.json()) as { processed: number; deduplicated: number };
    assert.equal(goodWebhookJson.processed, 1);

    const replayWebhook = await fetch(`${httpBaseUrl}/api/webhooks/email/sendgrid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${webhookSecret}` },
      body: webhookBody,
    });
    assert.equal(replayWebhook.status, 200);
    const replayJson = (await replayWebhook.json()) as { processed: number; deduplicated: number };
    assert.equal(replayJson.deduplicated, 1, 'Duplicate webhook event_id must be deduplicated atomically');

    // Wait briefly for WS broadcasts to arrive
    await new Promise((r) => setTimeout(r, 250));
    const wsEventNames = new Set(receivedWsEvents.map((e) => e.event));
    assert(wsEventNames.has('email:opened'), 'WS must broadcast email:opened');
    assert(wsEventNames.has('email:clicked'), 'WS must broadcast email:clicked');
    assert(wsEventNames.has('email:delivered'), 'WS must broadcast email:delivered');
    assert(wsEventNames.has('analytics:updated'), 'WS must broadcast analytics:updated');
    ws2.close();

    // Verify /api/analytics/overview, /api/campaigns/:id/analytics, and /api/leads/:id/detail
    const overviewRes = await fetch(`${httpBaseUrl}/api/analytics/overview?fresh=1`, { headers: authHeaders });
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as {
      kpis: {
        emailsAccepted: number;
        emailsDeliveredConfirmed: number;
        uniqueOpensEstimated: number;
        uniqueClicks: number;
        humanReplies: number;
        autoRepliesOoo: number;
        hardBounces: number;
        softBounces: number;
        openTrackingDisclaimer: string;
      };
    };
    assert(overview.kpis.emailsAccepted >= 2);
    assert.equal(overview.kpis.emailsDeliveredConfirmed, 1, 'Only webhook-confirmed delivery counts as confirmedDelivered');
    assert(overview.kpis.uniqueOpensEstimated >= 2);
    assert(overview.kpis.uniqueClicks >= 1);
    assert(overview.kpis.humanReplies >= 1);
    assert(overview.kpis.autoRepliesOoo >= 1);
    assert(overview.kpis.hardBounces >= 1);
    assert(overview.kpis.softBounces >= 1);
    assert(overview.kpis.openTrackingDisclaimer.toLowerCase().includes('estimate'));

    const campAnalyticsRes = await fetch(`${httpBaseUrl}/api/campaigns/${campaign.id}/analytics`, { headers: authHeaders });
    assert.equal(campAnalyticsRes.status, 200);
    const campAnalytics = (await campAnalyticsRes.json()) as {
      totals: { accepted: number; confirmedDelivered: number; uniqueClicks: number; humanReplies: number; autoRepliesOoo: number };
      byEmail: Array<{ scheduled_email_id: string; delivery_state: string; clicks_total: number }>;
      topLinks: Array<{ destination_url: string; unique_clicks: number }>;
    };
    assert.equal(campAnalytics.totals.confirmedDelivered, 1);
    assert.equal(campAnalytics.totals.uniqueClicks, 1);
    assert(campAnalytics.topLinks.some((l) => l.destination_url === 'https://glidemedia.example/dealership-case'));
    const dealerRowAnalytics = campAnalytics.byEmail.find((b) => b.scheduled_email_id === dealerEmail.id);
    assert.equal(dealerRowAnalytics?.delivery_state, 'confirmed_delivered');
    assert.equal(dealerRowAnalytics?.clicks_total, 1);

    const dentalDetailRes = await fetch(`${httpBaseUrl}/api/leads/${dentalLead.id}/detail`, { headers: authHeaders });
    assert.equal(dentalDetailRes.status, 200);
    const dentalDetail = (await dentalDetailRes.json()) as {
      research: { business_intelligence?: { business_model?: string } };
      timeline?: Array<{ type: string; is_automated?: boolean; is_estimate?: boolean }>;
    };
    assert(dentalDetail.research?.business_intelligence?.business_model, 'Lead detail must return persisted business_intelligence');
    assert(
      dentalDetail.timeline?.some((t) => t.type === 'opened' && t.is_automated === true && t.is_estimate === true),
      'Timeline must flag Apple MPP proxy open as automated + estimate'
    );
    assert(
      dentalDetail.timeline?.some((t) => t.type === 'auto_replied'),
      'Timeline must show separated auto_replied OOO event'
    );

    // Also quick HMAC token verification sanity check
    const signed = signTrackingToken('test-payload');
    assert.equal(verifyTrackingToken(signed), 'test-payload');
    assert.equal(verifyTrackingToken(`${signed}x`), null);

    console.log('[PASS] 5. Signed pixel/click tracking, MPP flagging, HMAC webhook delivery, live WS & analytics endpoints verified');
    console.log('\nALL INTELLIGENCE & ANALYTICS E2E CHECKS PASSED');
  } finally {
    setDryRunMailSink(null);
    setTestAiProvider(null);
    if (serverHandle) {
      await serverHandle.stop();
    }
    await new Promise<void>((resolve) => siteServer.close(() => resolve()));
    cleanupDbFiles(dbPathDirect);
    cleanupDbFiles(dbPathHttp);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
