import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function main() {
  const tempDbPath = path.join(os.tmpdir(), `glide-lead-lists-${Date.now()}.db`);
  process.env.GLIDE_DB_PATH = tempDbPath;
  process.env.GLIDE_TEST_MODE = '1';
  process.env.GLIDE_SMTP_DRY_RUN = '1';

  const { default: Database } = await import('better-sqlite3');
  const { db } = await import('../server/db.ts');
  const { hashPassword, newId } = await import('../server/crypto.ts');
  const { enrollLeadsIntoCampaignWithDedup, runWorkerTick } = await import('../server/worker.ts');

  const sqlite = new Database(tempDbPath);

  try {
    console.log('=== GLIDE Lead Lists E2E Test Suite ===');

    const { org: org1 } = await db.createOrganizationWithOwner({
      orgName: 'Lead Lists Org 1',
      fullName: 'Owner One',
      email: 'owner1@leadlists.local',
      passwordHash: hashPassword('StrongPass123!'),
    });

    const { org: org2 } = await db.createOrganizationWithOwner({
      orgName: 'Lead Lists Org 2',
      fullName: 'Owner Two',
      email: 'owner2@leadlists.local',
      passwordHash: hashPassword('StrongPass123!'),
    });

    // =========================================================================
    // 1. Seed 10,020 diverse leads quickly in SQLite (includes varied statuses,
    //    tags, suppressed, bounced, and same-email case-variant prospect rows)
    // =========================================================================
    const totalSeed = 10_005;
    const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const seededLeadIds: string[] = [];

    const insertLeadStmt = sqlite.prepare(`
      INSERT INTO leads (
        id, organization_id, first_name, last_name, email, company_name, website,
        industry, location, country, timezone, phone, custom_notes, tags,
        research_version, research_error, last_researched_at, research_status, outreach_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedTx = sqlite.transaction(() => {
      for (let i = 0; i < totalSeed; i++) {
        const id = newId();
        seededLeadIds.push(id);
        const createdAt = new Date(baseMs + i * 1000).toISOString();
        let researchStatus = 'pending';
        let outreachStatus = 'new';
        let tags: string[] = ['batch-10k'];
        let email = `lead-${String(i).padStart(5, '0')}@prospect.test`;
        let company = `Prospect Co ${String(i).padStart(5, '0')}`;

        if (i < 3000) {
          researchStatus = 'completed';
          outreachStatus = 'researched';
        } else if (i >= 3000 && i < 3500) {
          researchStatus = 'failed';
        } else if (i === 9998) {
          tags = ['vip', 'batch-10k'];
          company = 'Vip Duplicate Primary';
          email = 'shared-prospect@acme.test';
          researchStatus = 'completed';
          outreachStatus = 'researched';
        } else if (i === 9999) {
          tags = ['vip', 'batch-10k'];
          company = 'Vip Duplicate Secondary';
          email = 'SHARED-PROSPECT@acme.test'; // Same normalized email, distinct lead row
          researchStatus = 'completed';
          outreachStatus = 'researched';
        } else if (i === 10000) {
          tags = ['vip'];
          company = 'Suppressed Corp';
          email = 'suppressed-member@acme.test';
          researchStatus = 'completed';
        } else if (i === 10001) {
          tags = ['vip'];
          company = 'Bounced Corp';
          email = 'bounced-member@acme.test';
          outreachStatus = 'bounced';
        } else if (i >= 10002) {
          tags = ['extra'];
        }

        insertLeadStmt.run(
          id,
          org1.id,
          `First${i}`,
          `Last${i}`,
          email,
          company,
          `https://company-${i}.test`,
          'Home Services',
          'Austin, TX',
          'US',
          'America/Chicago',
          '',
          '',
          JSON.stringify(tags),
          1,
          researchStatus === 'failed' ? 'Sample error' : '',
          researchStatus === 'completed' ? createdAt : null,
          researchStatus,
          outreachStatus,
          createdAt,
          createdAt
        );
      }
    });
    seedTx();
    console.log(`[1/7] Seeded ${seededLeadIds.length} leads successfully.`);

    // =========================================================================
    // 2. List CRUD: create, rename, description, delete without deleting leads
    // =========================================================================
    const tempFolder = await db.createLeadList(org1.id, {
      name: 'Temp Folder',
      description: 'Folder to test safe deletion',
    });
    assert.equal(tempFolder.name, 'Temp Folder');
    assert.equal(tempFolder.description, 'Folder to test safe deletion');

    const renamed = await db.updateLeadList(org1.id, tempFolder.id, {
      name: 'Renamed Temp Folder',
      description: 'Updated description',
    });
    assert(renamed);
    assert.equal(renamed.name, 'Renamed Temp Folder');
    assert.equal(renamed.description, 'Updated description');

    const sampleTen = seededLeadIds.slice(0, 10);
    const tempAssign = await db.addLeadsToList(org1.id, tempFolder.id, sampleTen);
    assert.equal(tempAssign.added, 10);
    assert.equal(tempAssign.skipped, 0);

    const deleted = await db.deleteLeadList(org1.id, tempFolder.id);
    assert.equal(deleted, true);
    assert.equal(await db.getLeadList(org1.id, tempFolder.id), null);

    // Crucial: deleting list must NOT delete the 10 leads!
    const survivingLeads = await db.listLeadsByIds(org1.id, sampleTen);
    assert.equal(survivingLeads.length, 10, 'Deleting a list must preserve all original lead records');
    console.log('[2/7] List CRUD & non-destructive delete verified.');

    // =========================================================================
    // 3. Duplicate protection & Multi-list membership & Distinct same-email leads
    // =========================================================================
    const listAlpha = await db.createLeadList(org1.id, {
      name: 'Alpha VIP Folder',
      description: 'Multi-list & duplicate tests',
    });
    const listBeta = await db.createLeadList(org1.id, {
      name: 'Beta Outreach Folder',
      description: 'Second folder for shared leads',
    });

    const dupTestLeadId = seededLeadIds[9998];
    const dupEmailLeadId = seededLeadIds[9999];

    const firstAdd = await db.addLeadsToList(org1.id, listAlpha.id, [dupTestLeadId, dupEmailLeadId]);
    assert.equal(firstAdd.added, 2);
    assert.equal(firstAdd.skipped, 0);

    // Adding exact same lead_id again to the same list must be skipped cleanly
    const secondAdd = await db.addLeadsToList(org1.id, listAlpha.id, [dupTestLeadId]);
    assert.equal(secondAdd.added, 0);
    assert.equal(secondAdd.skipped, 1);

    // Same lead can belong to multiple lists simultaneously
    const crossListAdd = await db.addLeadsToList(org1.id, listBeta.id, [dupTestLeadId]);
    assert.equal(crossListAdd.added, 1);

    const memberships = await db.listListsForLead(org1.id, dupTestLeadId);
    assert.equal(memberships.length, 2);
    assert(memberships.some((m) => m.id === listAlpha.id));
    assert(memberships.some((m) => m.id === listBeta.id));

    // Removing lead from Alpha only removes membership link; Beta + lead record remain intact
    const removedCount = await db.removeLeadsFromList(org1.id, listAlpha.id, [dupEmailLeadId]);
    assert.equal(removedCount, 1);
    assert.equal((await db.listLeadsByIds(org1.id, [dupEmailLeadId])).length, 1);
    // Re-add dupEmailLeadId back into Alpha for campaign duplicate prospect testing later
    await db.addLeadsToList(org1.id, listAlpha.id, [dupEmailLeadId]);
    console.log('[3/7] Duplicate membership protection & multi-list membership verified.');

    // =========================================================================
    // 4. Add 10,000 leads directly & via Background Job (`assign_leads_to_list`)
    // =========================================================================
    const scaleListDirect = await db.createLeadList(org1.id, {
      name: '10K Direct Batch',
      description: 'Direct 10,000 lead chunked assignment',
    });

    let progressEvents = 0;
    const directBatchIds = seededLeadIds.slice(0, 10_000);
    const directRes = await db.addLeadsToList(org1.id, scaleListDirect.id, directBatchIds, () => {
      progressEvents++;
    });
    assert.equal(directRes.added, 10_000);
    assert.equal(directRes.skipped, 0);
    assert(progressEvents >= 20, `Expected chunked progress callbacks for 10k leads, got ${progressEvents}`);

    // Now also test background worker queue assignment using `selectAllMatching` + `filter`!
    const scaleListBg = await db.createLeadList(org1.id, {
      name: '10K Background Filtered Job',
      description: 'Background queue assignment via assign_leads_to_list',
    });
    await db.enqueueJob(
      org1.id,
      'assign_leads_to_list',
      {
        listIds: [scaleListBg.id],
        selectAllMatching: true,
        filter: { tag: 'batch-10k', statusFilter: 'all', search: '' },
      },
      new Date().toISOString()
    );

    const tickResult = await runWorkerTick(false);
    assert(tickResult.jobsProcessed >= 1, 'Worker tick should process assign_leads_to_list background job');

    const listsAfterBg = await db.listLeadLists(org1.id);
    const bgStats = listsAfterBg.find((l) => l.id === scaleListBg.id);
    assert(bgStats, 'Background target list must exist');
    assert.equal(bgStats.total_leads, 10_000, 'All 10,000 matching filtered leads should be added via background job');
    assert.equal(bgStats.researched_leads, 3_002, 'Researched leads count should match seeded researched leads');
    assert.equal(bgStats.failed_leads, 500, 'Failed research count should match 500 seeded failed leads');
    assert.equal(bgStats.pending_research_leads, 6_498, 'Pending research count should match remainder');
    console.log('[4/7] 10,000-lead direct batch + background job queue + live list stats verified.');

    // =========================================================================
    // 5. Pagination, Search & Filters inside an Opened 10,000-lead List
    // =========================================================================
    const page1 = await db.queryLeadsPaginated(org1.id, {
      listId: scaleListDirect.id,
      page: 1,
      pageSize: 50,
    });
    const page2 = await db.queryLeadsPaginated(org1.id, {
      listId: scaleListDirect.id,
      page: 2,
      pageSize: 50,
    });
    const page200 = await db.queryLeadsPaginated(org1.id, {
      listId: scaleListDirect.id,
      page: 200,
      pageSize: 50,
    });

    assert.equal(page1.total, 10_000);
    assert.equal(page1.totalPages, 200);
    assert.equal(page1.leads.length, 50);
    assert.equal(page2.leads.length, 50);
    assert.equal(page200.leads.length, 50);

    const p1Ids = new Set(page1.leads.map((l) => l.id));
    for (const l of page2.leads) {
      assert(!p1Ids.has(l.id), 'Page 1 and Page 2 inside opened list must never overlap');
    }

    // Search + tag filter scoped ONLY inside listAlpha (which has 2 leads, not all 10,005!)
    const alphaFiltered = await db.queryLeadsPaginated(org1.id, {
      listId: listAlpha.id,
      tag: 'vip',
      search: 'Duplicate',
      page: 1,
      pageSize: 50,
    });
    assert.equal(alphaFiltered.total, 2);
    assert.equal(alphaFiltered.counts.all, 2);

    const alphaIds = await db.listMatchingLeadIds(org1.id, { listId: listAlpha.id });
    assert.equal(alphaIds.length, 2);
    console.log('[5/7] Opened list 10k pagination, zero-overlap pages, search & tag filters verified.');

    // =========================================================================
    // 6. Campaign Enrollment with Duplicate Detection & Cross-Campaign Support
    // =========================================================================
    // Add suppressed (10000) and bounced (10001) + lead 0 (already enrolled check) into listAlpha
    await db.addLeadsToList(org1.id, listAlpha.id, [
      seededLeadIds[0],
      seededLeadIds[1],
      seededLeadIds[10_000],
      seededLeadIds[10_001],
    ]);

    await db.addSuppressionRecord(org1.id, {
      email: 'suppressed-member@acme.test',
      scope: 'global',
      campaign_id: null,
      reason: 'do_not_contact',
      source: 'manual',
      notes: 'test',
    });

    const camp1 = await db.createCampaign(org1.id, {
      name: 'Campaign One',
      status: 'draft',
    });
    const camp2 = await db.createCampaign(org1.id, {
      name: 'Campaign Two',
      status: 'draft',
    });

    // Pre-enroll seededLeadIds[0] directly into camp1 before enrolling listAlpha
    const preEnroll = await enrollLeadsIntoCampaignWithDedup(org1.id, camp1.id, [seededLeadIds[0]]);
    assert.equal(preEnroll.added, 1);

    // Enroll entire listAlpha into camp1:
    // Members of listAlpha = [9998 (shared-prospect@acme.test), 9999 (SHARED-PROSPECT@acme.test),
    //   0 (already enrolled), 1 (new eligible), 10000 (suppressed), 10001 (bounced)]
    const alphaMemberIds = await db.listLeadListMemberIds(org1.id, listAlpha.id);
    const enrollRes1 = await enrollLeadsIntoCampaignWithDedup(org1.id, camp1.id, alphaMemberIds);

    assert.equal(enrollRes1.totalTargeted, 6);
    assert.equal(enrollRes1.added, 2, 'Should enroll 1st shared-prospect lead + lead 1');
    assert.equal(enrollRes1.alreadyEnrolled, 1, 'Should count pre-enrolled lead 0');
    assert.equal(enrollRes1.duplicateProspects, 1, 'Should exclude 2nd same-email prospect record in camp1');
    assert.equal(enrollRes1.suppressed, 1, 'Should exclude suppressed prospect');
    assert.equal(enrollRes1.ineligible, 1, 'Should exclude bounced prospect');

    // Verify campaign_enrolled_count reflected in list stats
    const listsAfterCamp = await db.listLeadLists(org1.id);
    const alphaStats = listsAfterCamp.find((l) => l.id === listAlpha.id);
    assert(alphaStats);
    assert.equal(alphaStats.campaign_enrolled_count, 3, 'Alpha should report 3 distinct enrolled list members (1 pre-enrolled + 2 newly added)');

    // Same eligible prospects CAN be enrolled into a DIFFERENT campaign (Campaign Two)!
    const enrollRes2 = await enrollLeadsIntoCampaignWithDedup(org1.id, camp2.id, alphaMemberIds);
    assert.equal(enrollRes2.added, 3, 'Campaign 2 should independently enroll lead 0, lead 1, and 1st shared-prospect');
    assert.equal(enrollRes2.duplicateProspects, 1);
    assert.equal(enrollRes2.alreadyEnrolled, 0);
    console.log('[6/7] Campaign duplicate prospect exclusion & cross-campaign enrollment verified.');

    // =========================================================================
    // 7. Cross-Organization Isolation & Foreign Lead Rejection
    // =========================================================================
    assert.equal(await db.getLeadList(org2.id, listAlpha.id), null, 'Org 2 must not see Org 1 list');
    assert.equal(await db.deleteLeadList(org2.id, listAlpha.id), false, 'Org 2 must not delete Org 1 list');

    const org2List = await db.createLeadList(org2.id, { name: 'Org 2 Private List' });
    const crossOrgAssign = await db.addLeadsToList(org2.id, org2List.id, [seededLeadIds[0]]);
    assert.equal(crossOrgAssign.added, 0, 'Org 2 must never be able to assign Org 1 lead IDs into its list');
    assert.equal(crossOrgAssign.skipped, 1);
    console.log('[7/7] Cross-organization isolation & foreign lead rejection verified.');

    console.log('ALL LEAD LISTS E2E TESTS PASSED!');
  } finally {
    try {
      sqlite.close();
    } catch {
      // ignore
    }
    for (const suffix of ['', '-wal', '-shm']) {
      const f = `${tempDbPath}${suffix}`;
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('LEAD LISTS E2E TEST FAILED:', err);
    process.exit(1);
  });
