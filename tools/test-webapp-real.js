/*
Cluster node switch, end to end through upstream's own code.

tools/test-webapp.js stands in for showEditZone(), showEditZonePage() and
refreshZones() with small mirrors of upstream, which keeps it fast and lets it
stage awkward orderings. This file is the check on those mirrors: it loads the
real common.js, main.js, auth.js, cluster.js, zone.js and the rest, stubs
nothing but jQuery.ajax, logs in to a three node cluster through a secondary,
and walks the path the fork exists for - open a read-only copy, switch to the
primary from the banner, a load that fails after the node said yes, an answer
that arrives late, a zone the node does not have, a record form whose zone
changed behind it.

    node tools/test-webapp-real.js

Exit code is 0 when every check passes, 1 otherwise.
*/

"use strict";

const fs = require("fs"), path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");
const WWW = path.join(__dirname, "..", "DnsServerCore", "www");
const tick = (ms) => new Promise(r => setTimeout(r, ms || 0));
let fails = 0;
function check(name, a, e) { const ok = a === e; if (!ok) fails++; console.log(`  ${ok ? "ok  " : "FAIL"} ${name}` + (ok ? "" : `\n     expected: ${e}\n     actual:   ${a}`)); }

(async () => {
    const vc = new VirtualConsole();
    vc.on("jsdomError", (e) => { if (!/css|stylesheet|Not implemented/i.test(String(e))) console.log("   [jsdomError]", String(e).slice(0, 300)); });
    vc.on("error", (...a) => console.log("   [error]", ...a.map(x => String(x).slice(0, 300))));
    const html = fs.readFileSync(path.join(WWW, "index.html"), "utf8");
    const dom = new JSDOM(html, { url: "http://localhost:5380/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc });
    const w = dom.window;
    const ev = (f) => w.eval(fs.readFileSync(path.join(WWW, "js", f), "utf8"));
    ev("jquery.min.js");
    w.eval(`jQuery.expr.pseudos.visible = function (elem) { for (var e = elem; e && e.style; e = e.parentElement) { if (e.style.display === "none") return false; } return true; };
            jQuery.expr.pseudos.hidden = function (elem) { return !jQuery.expr.pseudos.visible(elem); };
            window.__ajax = []; jQuery.ajax = function (o) { window.__ajax.push(o); };
            window.scrollTo = function () {};
            window.Chart = function () { return { update: function(){}, data: { datasets: [], labels: [] }, options: {}, legend: { legendItems: [] }, getDatasetMeta: function(){ return {}; } }; }; window.Chart.defaults = { global: {} };`);
    ev("bootstrap.min.js"); ev("moment.min.js");
    for (const f of ["common.js", "main.js", "auth.js", "cluster.js", "zone.js", "other-zones.js", "apps.js", "dnsclient.js", "dhcp.js", "logs.js", "router.js", "ux.js", "search.js"]) ev(f);
    w.localStorage.setItem("token", "tok");
    for (let i = 0; i < 200 && !w.jQuery.isReady; i++) await tick(5);
    await tick(20);

    const urls = () => w.__ajax.map(o => o.url);
    const take = (re) => { const i = w.__ajax.findIndex(o => re.test(o.url)); if (i < 0) throw new Error("no request matching " + re + " in " + JSON.stringify(urls())); return w.__ajax.splice(i, 1)[0]; };
    const ok = (re, response) => take(re).success({ status: "ok", response: response });

    const perms = {}; ["Dashboard", "Zones", "Cache", "Allowed", "Blocked", "Apps", "DnsClient", "Settings", "DhcpServer", "Administration", "Logs"].forEach(s => perms[s] = { canView: true, canModify: true, canDelete: true });
    const nodes = [{ name: "ns0.c.example", type: "Secondary", state: "Connected", ipAddresses: [] }, { name: "ns1.c.example", type: "Primary", state: "Connected", ipAddresses: [] }, { name: "ns2.c.example", type: "Secondary", state: "Self", ipAddresses: [] }];
    console.log("boot requests:", urls());
    take(/session\/get/).success({ status: "ok", token: "tok", username: "admin", displayName: "Admin", info: { version: "15.6.2", dnsServerDomain: "ns2.c.example", clusterInitialized: true, clusterDomain: "c.example", clusterNodes: nodes, permissions: perms, defaultRecordTtl: 3600 } });
    await tick(20);
    check("main page is up", w.$("#pageMain").is(":visible"), true);
    check("real cluster.js filled the zones selector", w.$("#optZonesClusterNode").val(), "ns2.c.example");
    w.__ajax.length = 0;   // dashboard, update check etc.

    w.$("#mainPanelTabListZones").children("a").first().tab("show");
    const zone = (type, catalog) => ({ name: "zone.com", type: type, catalog: catalog, dnssecStatus: "Unsigned", disabled: false, internal: false, notifyFailed: false, notifyFailedFor: [] });
    const records = [];
    for (let i = 0; i < 30; i++) records.push({ name: "h" + i + ".zone.com", type: "A", ttl: 3600, disabled: false, rData: { ipAddress: "10.0.0." + i }, comments: "" });
    records.push({ name: "www.zone.com", type: "A", ttl: 3600, disabled: false, rData: { ipAddress: "10.9.9.9" }, comments: "" });

    w.showEditZone("zone.com", 1, "www", "");
    let req = take(/records\/get/);
    check("real zone.js asks the selected node", /node=ns2\.c\.example$/.test(req.url), true);
    req.success({ status: "ok", response: { zone: zone("Secondary", "cluster-catalog.c.example"), records: records } });
    await tick(10);
    check("editor is up", w.$("#divEditZone").is(":visible"), true);
    check("fuzzy filter applied by real showEditZonePage", w.$("#tableEditZoneBody tr").length, 1);
    check("add record hidden on the copy", w.$("#btnEditZoneAddRecord").is(":visible"), false);
    check("banner offers the primary", w.$("#divZoneNodeBanner .zone-node-switch").text(), "Edit on ns1.c.example (primary)");
    check("URL", w.location.search, "?t=zones&zone=zone.com&fn=www&node=ns2.c.example");
    check("editor selector enabled", w.$("#optEditZoneClusterNode").prop("disabled"), false);

    // banner click -> preflight -> reopen
    w.$("#divZoneNodeBanner .zone-node-switch")[0].click();
    req = take(/records\/get/);
    check("preflight has no listZone and targets ns1", /listZone/.test(req.url) === false && /node=ns1\.c\.example$/.test(req.url), true);
    req.success({ status: "ok", response: { zone: zone("Primary", "cluster-catalog.c.example"), records: [] } });
    req = take(/records\/get/);
    check("real reload: listZone on ns1", /listZone=true&node=ns1\.c\.example$/.test(req.url), true);
    req.success({ status: "ok", response: { zone: zone("Primary", "cluster-catalog.c.example"), records: records } });
    await tick(10);
    check("editable now", w.$("#btnEditZoneAddRecord").is(":visible"), true);
    check("filter kept", w.$("#txtEditZoneFilterName").val(), "www");
    check("rows", w.$("#tableEditZoneBody tr").length, 1);
    check("both selectors on primary", w.$("#optZonesClusterNode").val() + "|" + w.$("#optEditZoneClusterNode").val(), "ns1.c.example|ns1.c.example");
    check("banner gone", w.$("#divZoneNodeBanner").is(":visible"), false);
    check("URL on primary", w.location.search, "?t=zones&zone=zone.com&fn=www&node=ns1.c.example");

    // failed full load after a good preflight
    w.$("#optEditZoneClusterNode").val("ns0.c.example").trigger("change");
    take(/records\/get/).success({ status: "ok", response: { zone: zone("Secondary"), records: [] } });
    req = take(/records\/get/);
    req.success({ status: "error", errorMessage: "boom" });
    await tick(10);
    req = take(/records\/get/);
    check("rolled back: reopened on ns1", /listZone=true&node=ns1\.c\.example$/.test(req.url), true);
    check("selector back on ns1", w.$("#optZonesClusterNode").val(), "ns1.c.example");
    check("user is told why", /Could not open 'zone.com' on ns0\.c\.example \(.*boom/.test(w.$(".AlertPlaceholder").text()), true);
    req.success({ status: "ok", response: { zone: zone("Primary"), records: records } });
    await tick(10);
    check("editor back", w.$("#divEditZone").is(":visible"), true);

    // late response: ns1 asked, then ns2 asked; ns1 lands last
    w.showEditZone("zone.com", 1, "", "");
    const late = take(/records\/get/);
    w.$("#optZonesClusterNode").val("ns2.c.example");
    w.$("#optEditZoneClusterNode").val("ns2.c.example");
    w.showEditZone("zone.com", 1, "", "");
    take(/records\/get/).success({ status: "ok", response: { zone: zone("Secondary"), records: records } });
    late.success({ status: "ok", response: { zone: zone("Primary"), records: records } });
    await tick(10);
    check("the late answer is dropped: the newest request decides", w.$("#optZonesClusterNode").val() + "|" + w.$("#optEditZoneClusterNode").val(), "ns2.c.example|ns2.c.example");
    check("its zone type is the one on screen", w.$("#titleEditZone").attr("data-zone-type"), "Secondary");
    check("URL too", w.location.search, "?t=zones&zone=zone.com&node=ns2.c.example");

    // parent fallback through the real path
    w.showEditZone("nope.zone.com", 1, "", "");
    take(/records\/get/).success({ status: "ok", response: { zone: zone("Primary"), records: records } });
    await tick(10);
    check("parent substitution announced", /Zone Not Found/.test(w.$(".AlertPlaceholder").text()), true);

    // newest answer wins, on the real dashboard: an answer that has been
    // superseded is not drawn (drawing this empty one would throw)
    w.$("#mainPanelTabListDashboard").children("a").first().tab("show");
    await tick(20);
    w.__ajax.length = 0;
    w.refreshDashboard();
    const staleStats = take(/dashboard\/stats\/get/);
    w.$("#optDashboardClusterNode").val("ns1.c.example");
    w.refreshDashboard();
    let threw = false;
    try { staleStats.success({ status: "ok", response: {} }); } catch (e) { threw = true; }
    check("a superseded dashboard answer is dropped", threw, false);
    check("the newer request is for the newer node", /node=ns1\.c\.example$/.test(take(/dashboard\/stats\/get/).url), true);
    w.$("#mainPanelTabListZones").children("a").first().tab("show");
    w.__ajax.length = 0;

    // record guard with real modal functions
    w.showAddRecordModal();
    w.$("#titleEditZone").attr("data-zone", "other.com");
    const before = w.__ajax.length;
    w.$("#txtAddEditRecordName").val("x"); w.$("#txtAddEditRecordDataValue").val("10.1.1.1");
    w.addRecord();
    check("real addRecord refused", w.__ajax.length === before && /Not Saved/.test(w.$("#divAddEditRecordAlert").text()), true);

    // what the login page hands to the next session. Real logout() and login():
    // the first clears sessionData before showPageLogin(), the second goes to
    // showPageMain() without a reload
    const PARKED = "routerReturnTo";
    const session = (name) => ({ status: "ok", token: "tok-" + name, username: name, displayName: name, info: { version: "15.6.2", dnsServerDomain: "ns2.c.example", clusterInitialized: true, clusterDomain: "c.example", clusterNodes: nodes, permissions: perms, defaultRecordTtl: 3600 } });
    const signIn = async (name) => {
        w.__ajax.length = 0;
        w.login(name, "secret");
        take(/user\/login/).success(session(name));
        await tick(20);
    };
    const signOut = async () => {
        w.__ajax.length = 0;
        w.logout();
        take(/user\/logout/).success({ status: "ok" });
        await tick(20);
    };
    const openZone = async () => {
        w.$("#mainPanelTabListZones").children("a").first().tab("show");
        w.showEditZone("zone.com", 1, "www", "");
        take(/records\/get/).success({ status: "ok", response: { zone: zone("Primary"), records: records } });
        await tick(10);
    };
    const askedForZone = () => urls().some(u => /records\/get/.test(u));
    const parkedView = () => { const raw = w.sessionStorage.getItem(PARKED); return raw == null ? null : JSON.parse(raw); };

    w.$(".modal").modal("hide");
    await openZone();
    check("before signing out: the zone is in the URL", /zone=zone\.com&fn=www/.test(w.location.search), true);
    await signOut();
    check("signing out takes the view out of the URL", w.location.pathname + w.location.search, "/");
    check("the parked view is the user's own", parkedView().u, "admin");
    await signIn("bob");
    check("another user does not land on it", askedForZone(), false);
    check("but on the default view", /^\?t=dashboard(&|$)/.test(w.location.search), true);
    check("which is loaded", urls().some(u => /dashboard\/stats\/get/.test(u)), true);
    check("and nothing of it stays parked", parkedView().u + " " + /zone/.test(parkedView().q), "bob false");

    await openZone();
    await signOut();
    await signIn("bob");
    check("the same user returns to the view after signing out", askedForZone() && /zone=zone\.com&fn=www/.test(w.location.search), true);

    // timed out instead: sessionData is still there when the login page shows
    take(/records\/get/).success({ status: "ok", response: { zone: zone("Primary"), records: records } });
    await tick(10);
    w.showPageLogin();
    check("a timed out session keeps its URL", /zone=zone\.com/.test(w.location.search), true);
    await signIn("admin");
    check("another user signing in after a timeout does not land on it", askedForZone() || /zone=/.test(w.location.search), false);
    await openZone();
    w.showPageLogin();
    await signIn("admin");
    check("the same user does", askedForZone() && /zone=zone\.com&fn=www/.test(w.location.search), true);

    console.log(fails ? `\n${fails} FAILED` : "\nall real-script checks passed");
    process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
