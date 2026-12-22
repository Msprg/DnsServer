/*
Web console regression tests.

Loads the real index.html, the real jQuery/Bootstrap, and the fork's own
router.js / ux.js / search.js into jsdom, stubs only the HTTP layer, and drives
the same call sequences the console does.

Covers routing - including the class of bug where the URL is written correctly
and then overwritten a moment later by an async callback that misreads the DOM
- and the search box's keyboard handling, where a wrong guard silently either
swallows the user's keystrokes or hijacks every field on the page.

    npm install jsdom@22
    node tools/test-webapp.js

Exit code is 0 when every test passes, 1 otherwise.
*/

"use strict";

// not UTC: the dashboard's ranges are UTC and the query logs form is local
// time, and in UTC a missing conversion between the two cannot be seen
process.env.TZ = "America/New_York";

const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.dirname(__dirname);
const WWW = path.join(ROOT, "DnsServerCore", "www");

const results = [];

function check(name, actual, expected) {
    const ok = actual === expected;
    results.push({ name, ok, actual, expected });
    console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`);
    if (!ok) {
        console.log(`         expected: ${expected}`);
        console.log(`         actual:   ${actual}`);
    }
}

// --------------------------------------------------------------- environment

function boot(startUrl, seed) {
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", () => {});   // css parse noise from bootstrap
    if (process.env.ROUTER_TEST_VERBOSE) {
        virtualConsole.on("warn", (...a) => console.log("   [window warn]", ...a));
        virtualConsole.on("error", (...a) => console.log("   [window error]", ...a));
    }

    const html = fs.readFileSync(path.join(WWW, "index.html"), "utf8");

    const dom = new JSDOM(html, {
        url: "http://localhost:5380" + (startUrl || "/"),
        runScripts: "outside-only",
        pretendToBeVisual: true,
        virtualConsole,
    });

    const { window } = dom;

    // jsdom has no layout engine, so :visible would always be false. Bootstrap
    // and the fork both rely on it, so back it with the inline display style
    // the console actually toggles.
    function evaluate(file) {
        window.eval(fs.readFileSync(path.join(WWW, "js", file), "utf8"));
    }

    evaluate("jquery.min.js");
    window.eval(`
        jQuery.expr.pseudos.visible = function (elem) {
            for (var e = elem; e && e.style; e = e.parentElement) {
                if (e.style.display === "none") return false;
            }
            return true;
        };
        jQuery.expr.pseudos.hidden = function (elem) {
            return !jQuery.expr.pseudos.visible(elem);
        };
    `);
    evaluate("bootstrap.min.js");

    // minimal stand-ins for the parts of the console the router talks to
    window.eval(`
        var sessionData = { token: "t", username: "admin", info: { permissions: {} } };
        ["Dashboard","Zones","Cache","Allowed","Blocked","Apps","DnsClient",
         "Settings","DhcpServer","Administration","Logs"].forEach(function (s) {
            sessionData.info.permissions[s] = { canView: true };
        });

        window.__pending = [];
        function HTTPRequest(o) { window.__pending.push(o); }
        function showAlert() {}
        function hideAlert() {}
        function htmlEncode(v) { return String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
        function showPageLogin() {}
        function refreshDashboard() {}
        function refreshApps() {}
        function refreshDnsSettings() {}
        function loadDnsSettings() {}
        function refreshDhcpLeases() {}
        function refreshDhcpScopes() {}
        function showEditDhcpScope() {}
        function refreshCachedZonesList() {}
        function refreshAllowedZonesList() {}
        function refreshBlockedZonesList() {}
        function resolveQuery() {}
        function viewLog() {}
        function queryLogs() {}
        function refreshLogFilesList() {}
        function refreshQueryLogsTab() {}
        function refreshAdminSessions() {}
        function refreshAdminUsers() {}
        function refreshAdminGroups() {}
        function refreshAdminPermissions() {}
        function refreshAdminSsoConfig() {}
        function refreshAdminLdapConfig() {}
        function refreshAdminCluster() {}

        // the records a zone is loaded with; tests may replace this fixture
        var editZoneRecords = null;
        var editZoneFilteredRecords = null;

        window.__zoneRecords = [
            { name: "my.zone.com",      type: "A",     ttl: 3600, rData: { ipAddress: "10.0.0.7" }, comments: "" },
            { name: "www.zone.com",     type: "A",     ttl: 3600, rData: { ipAddress: "10.0.0.8" }, comments: "public" },
            { name: "zone.com",         type: "SOA",   ttl: 900,  rData: { primaryNameServer: "ns1.zone.com" }, comments: "" },
            { name: "mail.zone.com",    type: "MX",    ttl: 3600, rData: { exchange: "mx.zone.com", preference: 10 }, comments: "" },
            { name: "old.zone.com",     type: "CNAME", ttl: 300,  rData: { cname: "www.zone.com" }, comments: "retired" }
        ];

        // Reproduces upstream showEditZone()'s ordering exactly: hide both
        // panes, fetch, then call showEditZonePage() BEFORE showing the editor.
        function showEditZone(zone, showPageNumber, filterName, filterType) {
            if (showPageNumber == null) showPageNumber = 1;
            if (filterName == null) filterName = "";
            if (filterType == null) filterType = "";

            // as upstream: the node is read when the zone is asked for, and
            // stamped on the editor's selector when the answer is drawn
            var node = $("#optZonesClusterNode").val();

            $("#divViewZones").hide();
            $("#divEditZone").hide();

            // issued the way upstream does, with a success callback; deliver()
            // looks it up late, so a wrapper installed on it is honoured
            var request = { node: node, error: function () { $("#divViewZones").show(); }, fail: function () { request.error(); }, deliver: function () { request.success(); } };

            request.success = function () {
                $("#optEditZoneClusterNode").val(node);

                // tests may make the server answer with another zone (it
                // returns the closest parent of one it does not have) or type
                $("#titleEditZone").attr("data-zone", window.__answerZone || zone);
                $("#titleEditZone").attr("data-zone-type", window.__answerType || "Primary");
                $("#txtEditZoneFilterName").val(filterName);
                $("#txtEditZoneFilterType").val(filterType);
                $("#txtEditZonePageNumber").val(showPageNumber);

                editZoneRecords = window.__zoneRecords;
                editZoneFilteredRecords = null;

                showEditZonePage(showPageNumber);      // editor still hidden here

                $("#divEditZone").show();
            };

            HTTPRequest(request);
        }

        // Mirrors upstream's filtering contract, which is what the fork's zone
        // search hooks into: the filter is only evaluated when
        // editZoneFilteredRecords is null, and a name with no * or ? in it is
        // an EXACT match on the fully qualified name.
        function showEditZonePage(pageNumber) {
            if (pageNumber != null) $("#txtEditZonePageNumber").val(pageNumber);

            if (editZoneRecords == null) return;

            var filterName = $("#txtEditZoneFilterName").val();
            if (filterName === "") filterName = null;

            var filterType = $("#txtEditZoneFilterType").val();
            if (filterType === "") filterType = null;

            var zone = $("#titleEditZone").attr("data-zone");

            if (editZoneFilteredRecords == null) {
                if ((filterName != null) || (filterType != null)) {
                    editZoneFilteredRecords = [];

                    var filterDomain = null, filterRegex = null;

                    if (filterName != null) {
                        filterDomain = filterName.toLowerCase();
                        filterDomain = (filterDomain === "@") ? zone : filterDomain + "." + zone;

                        if ((filterName.indexOf("*") > -1) || (filterName.indexOf("?") > -1)) {
                            // backslashes are doubled: this whole block is a template literal
                            filterRegex = new RegExp("^" + filterDomain
                                .replace(/\\./g, "\\\\.").replace(/\\*/g, ".*").replace(/\\?/g, ".") + "$");
                        }
                    }

                    if (filterType != null) filterType = filterType.toUpperCase();

                    for (var i = 0; i < editZoneRecords.length; i++) {
                        var record = editZoneRecords[i];

                        if (filterRegex == null) {
                            if ((filterDomain != null) && (record.name.toLowerCase() !== filterDomain)) continue;
                        }
                        else if (!filterRegex.test(record.name.toLowerCase())) continue;

                        if ((filterType != null) && (record.type !== filterType)) continue;

                        record.index = i;
                        editZoneFilteredRecords.push(record);
                    }
                }
                else {
                    for (var j = 0; j < editZoneRecords.length; j++) editZoneRecords[j].index = j;
                    editZoneFilteredRecords = editZoneRecords;
                }
            }

            var rows = "";
            for (var k = 0; k < editZoneFilteredRecords.length; k++) {
                rows += "<tr data-name='" + editZoneFilteredRecords[k].name +
                    "' data-type='" + editZoneFilteredRecords[k].type + "'></tr>";
            }
            $("#tableEditZoneBody").html(rows);
        }

        function refreshZones(checkDisplay, pageNumber) {
            $("#divViewZones").hide();
            $("#divEditZone").hide();

            var request = { deliver: function () { request.success(); } };

            request.success = function () {
                if (pageNumber != null) $("#txtZonesPageNumber").val(pageNumber);
                $("#divViewZones").show();
            };

            HTTPRequest(request);
        }
    `);

    // each JSDOM gets its own sessionStorage and cookie jar, so a cross
    // navigation round trip (the SSO flow) has to be staged by hand here,
    // before router.js is evaluated and reads either of them
    if (seed != null)
        seed(window);

    evaluate("router.js");
    evaluate("ux.js");
    evaluate("search.js");

    return window;
}

// Router.init() and UX.init() run from jQuery's ready queue, which fires on a
// later tick than boot() returns - and with a 620 KB index.html that tick is
// not necessarily the next one. Poll rather than guess a delay.
function tick(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms || 0));
}

async function bootReady(startUrl, seed) {
    const window = boot(startUrl, seed);

    for (let i = 0; i < 200 && !window.jQuery.isReady; i++)
        await tick(5);

    if (!window.jQuery.isReady)
        throw new Error("jQuery never became ready");

    await tick(5);   // let the ready callbacks themselves run
    return window;
}

// resolves the single queued request, the way the browser would
function deliver(window) {
    const queue = window.__pending;
    while (queue.length) queue.shift().deliver();
}

// the search API is called with success/error rather than deliver
function respond(window, responseJSON) {
    const request = window.__pending.shift();
    if (request == null) throw new Error("no request was issued");
    request.success(responseJSON);
    return request;
}

// A synthetic jQuery.Event is the only reliable way to drive jQuery's keydown
// handlers here: jsdom builds KeyboardEvents with keyCode 0, so jQuery's
// event.which would come out as 0 for every key.
function press(window, props) {
    window.jQuery(window.document).trigger(window.jQuery.Event("keydown", props));
}

function pressIn(window, selector, props) {
    window.jQuery(selector).trigger(window.jQuery.Event("keydown", props));
}

// jsdom does not type for us, so the characters after the one that opened the
// box have to be put in by hand, exactly as the browser would have
function typeInto(window, selector, text) {
    press(window, { key: text.charAt(0) });

    if (text.length > 1)
        window.jQuery(selector).val(text).trigger("input");
}

const typeToSearch = (window, text) => typeInto(window, "#txtGlobalSearch", text);
const typeToZone = (window, text) => typeInto(window, "#txtEditZoneFilterName", text);

// what the zone editor's table is currently showing
function shownRecords(window) {
    return window.jQuery("#tableEditZoneBody tr").map(function () {
        return window.jQuery(this).attr("data-name");
    }).get();
}

function searchResponse(results) {
    return { response: { truncated: false, zones: [], results: results } };
}

function url(window) {
    return window.location.pathname + window.location.search;
}

function startRouter(window) {
    window.$("#pageMain").show();
    window.$("#pageLogin").hide();
    window.Router.start();
}

// A three node cluster, reached through ns2 (a secondary). Runs as a boot()
// seed, i.e. before the fork's files are evaluated, so that they find the same
// globals they would in the console. The selector code is upstream's own, cut
// out of cluster.js, and showQueryLogs() is upstream's own from logs.js: the
// point of these tests is how the fork behaves around the real thing.
function upstreamFunction(file, name) {
    const source = fs.readFileSync(path.join(WWW, "js", file), "utf8");
    const start = source.indexOf("\nfunction " + name + "(");
    if (start < 0) throw new Error(name + "() not found in " + file);
    const end = source.indexOf("\n}\n", start);
    return source.substring(start, end + 3);
}

function clusterSeed(window) {
    window.eval(fs.readFileSync(path.join(WWW, "js", "moment.min.js"), "utf8"));

    window.eval(`
        sessionData.info.clusterInitialized = true;
        sessionData.info.clusterDomain = "c.example";
        sessionData.info.dnsServerDomain = "ns2.c.example";
        sessionData.info.clusterNodes = [
            { name: "ns0.c.example", type: "Secondary" },
            { name: "ns1.c.example", type: "Primary" },
            { name: "ns2.c.example", type: "Secondary" }
        ];

        window.__calls = [];
        function resetQueryLogsForm() {}
        function logsClusterNodeChanged() { window.__calls.push("logsClusterNodeChanged"); }
        function showAddRecordModal() { window.__calls.push("showAddRecordModal"); }
        function showEditRecordModal() { window.__calls.push("showEditRecordModal"); }
        function addRecord() { window.__calls.push("addRecord"); }
        function updateRecord() { window.__calls.push("updateRecord"); }
    ` + upstreamFunction("cluster.js", "updateAllClusterNodeDropDowns")
      + upstreamFunction("cluster.js", "updateClusterNodeDropDown")
      + upstreamFunction("logs.js", "showQueryLogs"));
}

async function bootCluster(startUrl) {
    const window = await bootReady(startUrl, clusterSeed);
    window.updateAllClusterNodeDropDowns();   // showPageMain() does this before Router.start()
    startRouter(window);
    return window;
}

// -------------------------------------------------------------------- tests

async function main() {

console.log("\nOpening a zone keeps its parameters in the URL");
{
    const w = await bootReady();
    startRouter(w);
    check("lands on the default tab", url(w), "/?t=dashboard");

    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    check("zones tab", url(w), "/?t=zones");

    w.showEditZone("example.com", 1, "", "");
    check("URL set as soon as the zone is opened", url(w), "/?t=zones&zone=example.com");

    // the regression: showEditZonePage() fires while both panes are hidden
    deliver(w);
    check("URL survives the response landing", url(w), "/?t=zones&zone=example.com");
}

console.log("\nZone page and filters are carried, and do not stack history entries");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    w.showEditZone("example.com", 2, "www", "A");
    deliver(w);
    check("page and filters in URL", url(w), "/?t=zones&zone=example.com&p=2&fn=www&ft=A");

    w.$("#txtEditZonePageNumber").val(3);
    w.showEditZonePage(3);
    check("paging refines the URL", url(w), "/?t=zones&zone=example.com&p=3&fn=www&ft=A");
}

console.log("\nGoing back to the zone list drops the zone");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("example.com", 1, "", "");
    deliver(w);
    check("in the zone", url(w), "/?t=zones&zone=example.com");

    w.refreshZones(false, 1);
    deliver(w);
    check("back on the list", url(w), "/?t=zones");
}

console.log("\nRestoring a deep link from a cold boot");
{
    const w = await bootReady("/?t=zones&zone=example.com&p=2&fn=www");
    startRouter(w);
    deliver(w);
    check("zone editor is showing", w.$("#divEditZone").is(":visible"), true);
    check("data-zone restored", w.$("#titleEditZone").attr("data-zone"), "example.com");
    check("URL preserved", url(w), "/?t=zones&zone=example.com&p=2&fn=www");
}

console.log("\nSub-tabs are routable");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListSettings").children("a").first()[0].click();
    w.$("#settingsTabListRecursion").children("a").first()[0].click();
    check("settings sub-tab", url(w), "/?t=settings.recursion");

    w.$("#mainPanelTabListAdmin").children("a").first()[0].click();
    w.$("#adminTabListUsers").children("a").first()[0].click();
    check("admin sub-tab", url(w), "/?t=admin.users");
}

console.log("\nCopy-link reports the same URL the address bar shows");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("example.com", 1, "", "");
    deliver(w);
    check("Router.url() matches", w.Router.url(), "http://localhost:5380/?t=zones&zone=example.com");
}

console.log("\nAn SSO round trip comes back to the requested view");
{
    // the deep link that put the login page on screen
    const w1 = await bootReady("/?t=zones&zone=example.com&p=2");
    const parked = w1.sessionStorage.getItem("routerReturnTo");
    check("the route is parked before the browser leaves for the provider",
        parked != null, true);

    // /sso/login -> provider -> /sso/callback -> Location: "/" + token cookie
    const w2 = await bootReady("/", (w) => {
        w.sessionStorage.setItem("routerReturnTo", parked);
        w.document.cookie = "token=abc123";
    });
    check("the router has a route to restore", w2.Router.hasPendingRoute(), true);

    startRouter(w2);
    deliver(w2);
    check("landed back on the zone", url(w2), "/?t=zones&zone=example.com&p=2");
    check("the zone editor is showing", w2.$("#divEditZone").is(":visible"), true);
}

console.log("\nA parked route is spent once and never hijacks a plain visit");
{
    // same tab, no token cookie: the user just typed the console URL
    const stale = JSON.stringify({ q: "?t=zones&zone=example.com", at: Date.now() });
    const w1 = await bootReady("/", (w) => w.sessionStorage.setItem("routerReturnTo", stale));
    check("no route restored without an SSO return", w1.Router.hasPendingRoute(), false);
    startRouter(w1);
    check("lands on the default tab", url(w1), "/?t=dashboard");

    // an SSO return with an expired entry gets the default tab too
    const expired = JSON.stringify({ q: "?t=zones&zone=example.com", at: Date.now() - (31 * 60 * 1000) });
    const w2 = await bootReady("/", (w) => {
        w.sessionStorage.setItem("routerReturnTo", expired);
        w.document.cookie = "token=abc123";
    });
    check("an expired parked route is ignored", w2.Router.hasPendingRoute(), false);
    check("and is cleared rather than left to rot",
        w2.sessionStorage.getItem("routerReturnTo"), null);
}

console.log("\nA view parked by one user is not restored for another over SSO");
{
    // the parked entry a signed in user leaves behind, then the SSO callback
    async function ssoReturn(parkedBy, signedInAs) {
        const w = await bootReady("/", (win) => {
            win.sessionStorage.setItem("routerReturnTo",
                JSON.stringify({ q: "?t=zones&zone=example.com", at: Date.now(), u: parkedBy }));
            win.document.cookie = "token=abc123";
            win.eval("function showPageMain() { window.__routePending = Router.hasPendingRoute(); }");
            win.eval("sessionData = null;");   // nobody is signed in yet
        });

        w.eval(`sessionData = { token: "t", username: "${signedInAs}", info: ${PERMISSIONS} };`);
        w.showPageMain();
        startRouter(w);
        deliver(w);
        return w;
    }

    const PERMISSIONS = JSON.stringify({ permissions: Object.fromEntries(
        ["Dashboard", "Zones", "Cache", "Allowed", "Blocked", "Apps", "DnsClient", "Settings", "DhcpServer", "Administration", "Logs"]
            .map((s) => [s, { canView: true }])) });

    const other = await ssoReturn("alice", "bob");
    check("dropped before showPageMain() picks its default loads", other.__routePending, false);
    check("bob lands on the default tab", url(other), "/?t=dashboard");

    const same = await ssoReturn("alice", "alice");
    check("alice is taken back to her zone", url(same), "/?t=zones&zone=example.com");

    // a link opened before anyone signed in belongs to nobody
    const link = await ssoReturn(null, "bob");
    check("a link still opens for whoever signs in", url(link), "/?t=zones&zone=example.com");

    // once that link has been opened by someone, it is their view
    check("and is theirs from then on",
        JSON.parse(link.sessionStorage.getItem("routerReturnTo")).u, "bob");
}

console.log("\nTyping anywhere opens the search box");
{
    const w = await bootReady();
    startRouter(w);

    typeToSearch(w, "web");
    check("the keystrokes land in the search box", w.$("#txtGlobalSearch").val(), "web");
    check("and it has the focus", w.document.activeElement.id, "txtGlobalSearch");

    await tick(400); // past the debounce
    const request = w.__pending.shift();
    check("a search was issued", request != null, true);
    check("across every zone", /[?&]zone=/.test(request.url), false);
}

console.log("\nType to search keeps its hands off everything else");
{
    const w = await bootReady();
    startRouter(w);

    // a real field on the page: its own keystrokes are not ours to take
    pressIn(w, "#txtZonesFilterName", { key: "w" });
    check("typing in a field is left alone", w.$("#txtGlobalSearch").val(), "");

    press(w, { key: "f", ctrlKey: true });
    check("ctrl combinations are left to the browser", w.$("#txtGlobalSearch").val(), "");

    press(w, { key: "Tab" });
    check("named keys are not printable characters", w.$("#txtGlobalSearch").val(), "");

    press(w, { key: "/" });
    check("slash opens the box without seeding it", w.$("#txtGlobalSearch").val(), "");
    check("but does focus it", w.document.activeElement.id, "txtGlobalSearch");
}

console.log("\nInside a zone, typing goes to that zone's own search");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);

    typeToZone(w, "my");
    check("the keystrokes land in the zone's filter", w.$("#txtEditZoneFilterName").val(), "my");
    check("and not in the header box", w.$("#txtGlobalSearch").val(), "");

    await tick(300);
    check("the table is filtered as you type, with no Go press",
        shownRecords(w).join(","), "my.zone.com");
    check("nothing was asked of the server", w.__pending.length, 0);

    // the header box stays global even from in here
    w.$("#txtGlobalSearch").val("www").trigger("input");
    await tick(400);
    check("the header search is never scoped to the zone",
        /[?&]zone=/.test(w.__pending.shift().url), false);
}

console.log("\nThe zone search is fuzzy, not an exact match hunt");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);

    const filter = async (text) => {
        w.$("#txtEditZoneFilterName").val(text).trigger("input");
        await tick(300);
        return shownRecords(w);
    };

    // "ww" is half a label, so upstream's exact match on "ww.zone.com" finds
    // nothing; a whole label would pass either way and prove nothing.
    // old.zone.com comes along because it is a CNAME pointing at www.
    check("half a label matches, no stars needed",
        (await filter("ww")).join(","), "www.zone.com,old.zone.com");
    check("a record is found by its value",
        (await filter("10.0.0.8")).join(","), "www.zone.com");
    check("and by its comment", (await filter("retired")).join(","), "old.zone.com");
    check("and by its type", (await filter("mx")).join(","), "mail.zone.com");
    check("space separated terms all have to match",
        (await filter("zone a 10.0.0.7")).join(","), "my.zone.com");
    check("a term that matches nothing empties the table",
        (await filter("nosuchthing")).length, 0);
    check("clearing it brings everything back", (await filter("")).length, 5);

    // upstream's wildcard syntax is left exactly as it was
    check("a wildcard filter still anchors the way upstream does",
        (await filter("*.zone.com")).length, 0);
    check("a wildcard filter matches on the zone relative name",
        (await filter("w*")).join(","), "www.zone.com");
}

console.log("\nArrows highlight a result and enter opens it");
{
    const w = await bootReady();
    startRouter(w);

    typeToSearch(w, "api");
    await tick(400);

    respond(w, searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "api.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } },
        { zone: "other.example", zoneType: "Primary", record: { name: "api.other.example", type: "A", rData: { ipAddress: "10.0.0.2" } } }
    ]));
    check("both results are listed", w.$(".global-search-item").length, 2);

    pressIn(w, "#txtGlobalSearch", { which: 40 });
    pressIn(w, "#txtGlobalSearch", { which: 40 });
    check("the second result is highlighted",
        w.$(".global-search-item.active").attr("data-zone"), "other.example");

    pressIn(w, "#txtGlobalSearch", { which: 13 });
    deliver(w);
    check("enter opens it, filtered to that one record",
        url(w), "/?t=zones&zone=other.example&fn=%3Dapi&ft=A");

    pressIn(w, "#txtGlobalSearch", { which: 38 });
    check("the results are dismissed once one is taken",
        w.$("#divGlobalSearchResults").is(":visible"), false);

    // the reported bug: the term stayed put, so the next thing typed was
    // appended to it and searched for "zone.commy"
    check("and the box is emptied, not left holding the old term",
        w.$("#txtGlobalSearch").val(), "");
}

console.log("\nThe zone row ranks by how often a zone is opened");
{
    const w = await bootReady();
    startRouter(w);

    // opening a zone, paging inside it, and filtering it is one visit, not four
    const visit = (zone) => {
        w.showEditZone(zone, 1, "", "");
        deliver(w);
        w.showEditZonePage(2);
        w.showEditZonePage(3);
        w.refreshZones(false, 1);
        deliver(w);
    };

    // the quiet zone is visited last, so ranking by recency and ranking by use
    // disagree here - which is the whole point of the row
    visit("busy.example");
    visit("busy.example");
    visit("busy.example");
    visit("quiet.example");

    check("the most opened zone leads, not the most recent one",
        w.UX.zoneUsage().join(","), "busy.example,quiet.example");
    check("paging inside a zone is not counted as reopening it",
        JSON.parse(w.localStorage.getItem("zoneUsage:admin"))["busy.example"].n, 3);

    check("a chip per zone", w.$("#divFrequentZones .zone-chip").length, 2);
    check("leader first", w.$("#divFrequentZones .zone-chip-open").first().attr("data-zone"), "busy.example");

    // the chips sit on the button row, after the buttons so they yield to them
    check("the row is on the buttons' row",
        w.$("#divFrequentZones").prev().hasClass("pull-right"), true);

    w.$("#divFrequentZones .zone-chip-forget").first()[0].click();
    check("a zone can be dropped from the row", w.UX.zoneUsage().join(","), "quiet.example");
    check("and the chip goes with it", w.$("#divFrequentZones .zone-chip").length, 1);

    w.$("#divFrequentZones .zone-chip-open").first()[0].click();
    deliver(w);
    check("clicking a chip opens that zone", url(w), "/?t=zones&zone=quiet.example");
}

console.log("\nThe zone row follows you into a zone");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    const visit = (zone) => {
        w.showEditZone(zone, 1, "", "");
        deliver(w);
        w.refreshZones(false, 1);
        deliver(w);
    };

    visit("one.example");
    visit("two.example");

    // the editor's own copy, so switching zones needs no trip back to the list
    w.showEditZone("one.example", 1, "", "");
    deliver(w);
    check("the editor carries the row too",
        w.$("#divFrequentZonesEditor .zone-chip").length, 2);
    check("it sits between Back and the cluster selector",
        w.$("#divFrequentZonesEditor").prev().find("#optEditZoneClusterNode").length, 1);

    check("the zone being viewed is marked",
        w.$("#divFrequentZonesEditor .zone-chip.active .zone-chip-open").attr("data-zone"), "one.example");
    check("and only that one", w.$("#divFrequentZonesEditor .zone-chip.active").length, 1);

    // straight to another zone without going back first
    w.$("#divFrequentZonesEditor .zone-chip-open[data-zone='two.example']")[0].click();
    deliver(w);
    check("a chip switches zones from inside a zone", url(w), "/?t=zones&zone=two.example");
    check("and the marker follows",
        w.$("#divFrequentZonesEditor .zone-chip.active .zone-chip-open").attr("data-zone"), "two.example");

    w.refreshZones(false, 1);
    deliver(w);
    check("back on the list, nothing is marked", w.$(".zone-chip.active").length, 0);
}

console.log("\nThe old recent-zones list is carried over, not thrown away");
{
    const w = await bootReady("/", (win) =>
        win.localStorage.setItem("recentZones", JSON.stringify(["newest.example", "older.example"])));

    check("the previous list becomes the starting order",
        w.UX.zoneUsage().join(","), "newest.example,older.example");
    check("and is not migrated a second time", w.localStorage.getItem("recentZones"), null);

    // a zone opened once now outranks anything only carried over
    startRouter(w);
    w.showEditZone("older.example", 1, "", "");
    deliver(w);
    check("a real visit beats a migrated entry", w.UX.zoneUsage()[0], "older.example");
}

console.log("\nUpstream rough edges the fork papers over");
{
    const w = await bootReady();
    startRouter(w);

    // it deletes config files off disk; blue btn-primary reads as "safe default"
    check("Restore Settings is styled as the destructive action it is",
        w.$("#btnRestoreSettings").hasClass("btn-danger"), true);
    check("and no longer as the safe one",
        w.$("#btnRestoreSettings").hasClass("btn-primary"), false);
}

console.log("\nCluster node selectors stay where the user put them");
{
    const w = await bootCluster();

    check("zones starts on the node the console was reached through",
        w.$("#optZonesClusterNode").val(), "ns2.c.example");

    w.$("#optDashboardClusterNode").val("ns2.c.example");
    w.$("#optSettingsClusterNode").val("ns2.c.example");
    w.localStorage.setItem("dashboardClusterNode", "ns1.c.example");   // another browser tab chose this
    w.localStorage.setItem("settingsClusterNode", "cluster");
    w.updateAllClusterNodeDropDowns();   // any Settings load or Cluster refresh
    check("another tab's dashboard node does not move this tab's selector",
        w.$("#optDashboardClusterNode").val(), "ns2.c.example");
    check("nor its settings node",
        w.$("#optSettingsClusterNode").val(), "ns2.c.example");

    w.$("#optZonesClusterNode").val("ns0.c.example");
    w.sessionData.info.clusterNodes.shift();   // ns0 leaves the cluster
    w.updateAllClusterNodeDropDowns();
    check("a selector whose node is gone falls back to this server, not the first in the list",
        w.$("#optZonesClusterNode").val(), "ns2.c.example");
}

console.log("\nSwitching node inside the zone editor");
{
    const w = await bootCluster();
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    w.__answerType = "Secondary";
    w.showEditZone("zone.com", 1, "www", "");
    deliver(w);

    check("the editor's node selector is usable", w.$("#optEditZoneClusterNode").prop("disabled"), false);
    check("the URL names the node", url(w), "/?t=zones&zone=zone.com&fn=www&node=ns2.c.example");
    check("a read-only copy says so", w.$("#divZoneNodeBanner").is(":visible"), true);
    check("and offers the primary node", w.$("#divZoneNodeBanner .zone-node-switch").attr("data-node"), "ns1.c.example");

    // the other node does not have the zone: the server answers with a parent
    w.$("#optEditZoneClusterNode").val("ns0.c.example").trigger("change");
    check("the zone is looked for on the other node first",
        /records\/get\?domain=zone\.com&zone=zone\.com&node=ns0\.c\.example$/.test(w.__pending[0].url), true);
    check("nothing has moved while that is in flight", w.$("#optZonesClusterNode").val(), "ns2.c.example");
    respond(w, { response: { zone: { name: "com" } } });
    check("a node without the zone leaves the editor where it was", w.$("#optEditZoneClusterNode").val(), "ns2.c.example");
    check("and every zone operation still targets the old node", w.$("#optZonesClusterNode").val(), "ns2.c.example");
    check("without reloading anything", w.__pending.length, 0);

    // one click from the banner
    const entries = w.history.length;
    w.__answerType = "Primary";
    w.$("#divZoneNodeBanner .zone-node-switch")[0].click();
    respond(w, { response: { zone: { name: "zone.com" } } });
    check("zone operations now target the primary", w.$("#optZonesClusterNode").val(), "ns1.c.example");
    check("the zone is asked for on the primary", w.__pending[0].node, "ns1.c.example");
    deliver(w);
    check("the editor shows the primary", w.$("#optEditZoneClusterNode").val(), "ns1.c.example");
    check("same zone, same search, new node", url(w), "/?t=zones&zone=zone.com&fn=www&node=ns1.c.example");
    check("the search still applies", shownRecords(w).join(","), "www.zone.com,old.zone.com");
    check("the banner is gone on the editable copy", w.$("#divZoneNodeBanner").is(":visible"), false);
    check("a node switch is not a new history entry", w.history.length, entries);
}

console.log("\nA node switch that cannot finish, and answers that arrive late");
{
    const w = await bootCluster();
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("zone.com", 1, "www", "");
    deliver(w);

    // the node says it has the zone, and then fails to deliver it
    w.$("#optEditZoneClusterNode").val("ns1.c.example").trigger("change");
    respond(w, { response: { zone: { name: "zone.com" } } });
    w.__pending.shift().fail();
    await tick(10);
    check("the selector goes back to the node that worked", w.$("#optZonesClusterNode").val(), "ns2.c.example");
    check("and the zone is reopened there", w.__pending.length === 1 && w.__pending[0].node, "ns2.c.example");
    deliver(w);
    check("with the search it had", url(w), "/?t=zones&zone=zone.com&fn=www&node=ns2.c.example");

    // asked for on ns1, then on ns0; the ns1 answer arrives last
    w.$("#optZonesClusterNode").val("ns1.c.example").trigger("change");
    deliver(w);
    w.showEditZone("zone.com", 1, "", "");
    const late = w.__pending.shift();
    w.$("#optZonesClusterNode").val("ns0.c.example").trigger("change");
    w.__pending.length = 0;
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);
    late.deliver();
    check("zone operations target the node whose records are on screen",
        w.$("#optZonesClusterNode").val(), w.$("#optEditZoneClusterNode").val());
    check("which is the one asked for last: the late answer is dropped", w.$("#optZonesClusterNode").val(), "ns0.c.example");
    check("and the URL agrees", url(w), "/?t=zones&zone=zone.com&node=ns0.c.example");

    // the list's own reload fails: upstream puts the old rows back up
    w.refreshZones();
    deliver(w);
    await tick(5);
    w.$("#optZonesClusterNode").val("ns1.c.example").trigger("change");
    w.refreshZones();             // the selector's inline onchange, which jsdom does not run
    w.__pending.length = 0;       // never answered
    w.$("#divViewZones").show();  // what upstream's error callback does
    await tick(5);
    check("a list that failed to reload keeps the selector on the node its rows are from",
        w.$("#optZonesClusterNode").val(), "ns0.c.example");
}

console.log("\nForward with a dialog open leaves the history as it was");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    for (const zone of ["one.example", "two.example", "three.example"]) {
        w.showEditZone(zone, 1, "", "");
        deliver(w);
    }
    w.history.go(-2);
    await tick(50);
    deliver(w);
    check("back at the first zone", url(w), "/?t=zones&zone=one.example");

    w.$("#modalAddEditRecord").modal("show");
    w.history.forward();
    await tick(80);
    check("the dialog is closed", w.$("#modalAddEditRecord").data("bs.modal").isShown, false);
    check("the view has not moved", url(w), "/?t=zones&zone=one.example");
    check("nothing was loaded behind it", w.__pending.length, 0);

    w.history.go(2);
    await tick(50);
    deliver(w);
    check("and the entries ahead are still there", url(w), "/?t=zones&zone=three.example");
}

console.log("\nThe node in the URL is the node the view opens on");
{
    const w = await bootCluster("/?t=zones&zone=zone.com&node=ns1.c.example");
    check("the selector is set before the zone is loaded", w.$("#optZonesClusterNode").val(), "ns1.c.example");
    deliver(w);
    check("and the URL keeps it", url(w), "/?t=zones&zone=zone.com&node=ns1.c.example");

    const gone = await bootCluster("/?t=zones&zone=zone.com&node=ns9.c.example");
    deliver(gone);
    check("a node that no longer exists falls back to the selector, and the URL says which",
        url(gone), "/?t=zones&zone=zone.com&node=ns2.c.example");

    const single = await bootReady();
    startRouter(single);
    single.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(single);
    check("off a cluster the URL carries no node", url(single), "/?t=zones");
}

console.log("\nA reload of the zone on screen keeps the search and the page");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("zone.com", 1, "www", "A");
    deliver(w);

    w.showEditZone("zone.com");   // what upstream calls after Add Record with Overwrite
    deliver(w);
    check("the search survives", w.$("#txtEditZoneFilterName").val(), "www");
    check("and the type", w.$("#txtEditZoneFilterType").val(), "A");

    w.showEditZone("zone.com", 1, "", "");   // an explicit request for no filter is honoured
    deliver(w);
    check("unless the caller says otherwise", w.$("#txtEditZoneFilterName").val(), "");

    w.showEditZone("zone.com", 1, "=my", "");
    deliver(w);
    check("=name matches one record name exactly", shownRecords(w).join(","), "my.zone.com");
    w.showEditZone("zone.com", 1, "m", "");
    deliver(w);
    check("where the bare text matches anything containing it", shownRecords(w).length > 1, true);
}

console.log("\nA zone the server does not have");
{
    const w = await bootReady();
    startRouter(w);
    w.UX.forgetAllZones();
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    let alerts = [];
    w.showAlert = function (type, title) { alerts.push(title); };

    w.__answerZone = "com";   // the closest parent it does have
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);
    check("the substitution is announced", alerts.join(","), "Zone Not Found!");
    check("and the parent is not counted as a zone the user opens", w.UX.zoneUsage().indexOf("com"), -1);
}

console.log("\nBack with a dialog open closes the dialog");
{
    const w = await bootCluster();
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("one.example", 1, "", "");
    deliver(w);
    w.showEditZone("two.example", 1, "", "");
    deliver(w);

    w.showAddRecordModal();
    w.$("#modalAddEditRecord").modal("show");
    w.history.back();
    await tick(50);
    check("no other zone is loaded behind it", w.__pending.length, 0);
    check("the address bar still matches the screen", url(w), "/?t=zones&zone=two.example&node=ns2.c.example");
    check("the dialog is closed", w.$("#modalAddEditRecord").data("bs.modal").isShown, false);

    // and should the editor change behind an open form anyway
    w.__calls.length = 0;
    w.showAddRecordModal();
    w.$("#titleEditZone").attr("data-zone", "one.example");
    w.addRecord();
    check("a form opened for one zone does not save into another", w.__calls.join(","), "showAddRecordModal");
    w.$("#titleEditZone").attr("data-zone", "two.example");
    w.addRecord();
    check("and saves normally into its own", w.__calls.join(","), "showAddRecordModal,addRecord");

    w.__calls.length = 0;
    w.showAddRecordModal();
    w.$("#optZonesClusterNode").val("ns1.c.example");
    w.addRecord();
    check("nor into the same zone on another node", w.__calls.join(","), "showAddRecordModal");
    w.$("#optZonesClusterNode").val("ns2.c.example");

    w.__calls.length = 0;
    w.showEditRecordModal();
    w.$("#titleEditZone").attr("data-zone", "one.example");
    w.updateRecord();
    check("an edit is held to the same rule", w.__calls.join(","), "showEditRecordModal");
    w.$("#titleEditZone").attr("data-zone", "two.example");
    w.updateRecord();
    check("and goes through where it belongs", w.__calls.join(","), "showEditRecordModal,updateRecord");
}

console.log("\nThe first load asks the node the URL names");
{
    const w = await bootReady("/?t=dashboard&node=ns1.c.example", clusterSeed);
    w.localStorage.setItem("dashboardClusterNode", "cluster");   // another tab's choice
    w.updateAllClusterNodeDropDowns();   // showPageMain(), which then loads the dashboard, before Router.start()
    check("already at the rebuild showPageMain loads from", w.$("#optDashboardClusterNode").val(), "ns1.c.example");
}

console.log("\nOverlapping zone loads");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    let alerts = [];
    w.showAlert = function (type, title) { alerts.push(title); };

    w.showEditZone("zone.com", 1, "", "");
    w.showEditZone("sub.zone.com", 1, "", "");
    deliver(w);   // zone.com is drawn first, then sub.zone.com
    check("a parent zone that was itself asked for is not reported as a substitute", alerts.length, 0);
}

console.log("\nThe read-only banner and the zone list");
{
    const w = await bootCluster();
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    w.$("#tableZonesBody").html('<tr><td><input type="checkbox" data-zone="zone.com" /></td></tr>');
    await tick(5);

    w.__answerType = "Secondary";
    w.editZoneInfo = { catalog: "cluster-catalog.c.example" };
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);
    check("a cluster managed zone is offered for editing on the primary",
        w.$("#divZoneNodeBanner .zone-node-switch").text(), "Edit on ns1.c.example (primary)");

    w.editZoneInfo = { catalog: null };
    w.showEditZonePage(1);
    check("any other secondary zone only for opening there",
        w.$("#divZoneNodeBanner .zone-node-switch").text(), "Open on ns1.c.example (primary)");

    w.__answerType = "Stub";
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);
    check("a stub zone is the same on every node, so no banner", w.$("#divZoneNodeBanner").is(":visible"), false);

    w.refreshZones();
    deliver(w);
    w.$("#tableZonesBody").html('<tr><td><input type="checkbox" data-zone="other.com" /></td></tr><tr><td><input type="checkbox" data-zone="zone.com" /></td></tr>');
    await tick(5);
    check("back on the list, the zone that was left is marked",
        w.$("#tableZonesBody tr.zone-row-returned input").attr("data-zone"), "zone.com");
}

console.log("\nBack to a view whose node has left the cluster");
{
    const w = await bootCluster();
    w.$("#optDashboardClusterNode").val("ns0.c.example").trigger("change");
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);

    w.sessionData.info.clusterNodes.shift();
    w.updateAllClusterNodeDropDowns();
    w.history.back();
    await tick(50);
    deliver(w);
    check("the URL is corrected to the node the view opened on", url(w), "/?t=dashboard&node=cluster");
}

console.log("\nDashboard drill-downs keep the dashboard's node and range");
{
    const w = await bootCluster();
    check("on the dashboard", url(w), "/?t=dashboard&node=cluster");

    w.$("#optDashboardClusterNode").val("ns1.c.example").trigger("change");
    check("the dashboard's node is in the URL", url(w), "/?t=dashboard&node=ns1.c.example");

    const entries = w.history.length;
    w.showQueryLogs(null, null, null, "NxDomain", null);   // what a stat tile calls
    check("logs open on the dashboard's node", w.$("#optLogsClusterNode").val(), "ns1.c.example");
    check("from the start of the dashboard's range", w.$("#txtQueryLogStart").val() !== "", true);
    check("as a new history entry", w.history.length, entries + 1);
    check("for the logs, filter and range included",
        /^\/\?t=logs\.query&start=[^&]+&end=[^&]+&rcode=NxDomain&node=ns1\.c\.example$/.test(url(w)), true);
    check("with no notice for a single node", w.$("#divLogsNodeNotice").is(":visible"), false);

    w.history.back();
    await tick(50);
    check("back returns to the dashboard", url(w), "/?t=dashboard&node=ns1.c.example");

    w.$("#optDashboardClusterNode").val("cluster");
    w.showQueryLogs("example.com", null, "cluster", null, null);   // a top domains row, dashboard on Cluster
    check("cluster wide numbers say which node the logs are from", w.$("#divLogsNodeNotice").is(":visible"), true);
    check("and offer the others", w.$("#divLogsNodeNotice .logs-node-link").length, 2);

    const other = w.$("#divLogsNodeNotice .logs-node-link").first();
    const target = other.attr("data-node");
    other[0].click();
    check("one click moves the logs to another node", w.$("#optLogsClusterNode").val(), target);
    check("keeping the filter the drill-down set",
        url(w).indexOf("qname=example.com") > 0 && url(w).indexOf("node=" + target) > 0, true);

    // exact windows: the server counts whole UTC days, the form is local time
    const FORMAT = "YYYY-MM-DDTHH:mm";

    w.$("#mainPanelTabListDashboard").addClass("active");
    w.$("#mainPanelTabPaneDashboard").addClass("active");
    w.$("input[name=rdStatType][value=lastWeek]").prop("checked", true);
    w.showQueryLogs(null, null, null, "NxDomain", null);
    check("last week ends where today (UTC) begins",
        w.$("#txtQueryLogEnd").val(), w.moment.utc().startOf("day").local().format(FORMAT));
    check("and starts seven days before that",
        w.$("#txtQueryLogStart").val(), w.moment.utc().startOf("day").subtract(7, "days").local().format(FORMAT));

    w.$("#mainPanelTabListDashboard").addClass("active");
    w.$("#mainPanelTabPaneDashboard").addClass("active");
    w.$("input[name=rdStatType][value=custom]").prop("checked", true);
    w.$("#dpCustomDayWiseStart").val("2026-11-01T00:00");
    w.$("#dpCustomDayWiseEnd").val("2026-11-30T00:00");
    w.showQueryLogs(null, null, null, "NxDomain", null);
    check("a custom range of days is read as UTC, as the dashboard does",
        w.$("#txtQueryLogStart").val(), w.moment.utc("2026-11-01T00:00").local().format(FORMAT));
    check("and includes its last day",
        w.$("#txtQueryLogEnd").val(), w.moment.utc("2026-12-01T00:00").local().format(FORMAT));
}

console.log("\nClicking the Dashboard tab refreshes it");
{
    const w = await bootCluster();
    let refreshed = 0;
    w.refreshDashboard = function () { refreshed++; };

    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.$("#mainPanelTabListDashboard").children("a").first()[0].click();
    await tick(50);
    check("once the pane is active", refreshed > 0, true);
}

console.log("\nBack and forward");
{
    const w = await bootReady();
    startRouter(w);
    w.$("#mainPanelTabListZones").children("a").first()[0].click();
    deliver(w);
    w.showEditZone("example.com", 1, "", "");
    deliver(w);
    check("at the zone", url(w), "/?t=zones&zone=example.com");

    w.history.back();
    // jsdom applies history changes asynchronously
}

// ------------------------------------------------ unsaved settings guard

// A Settings load that goes through HTTPRequest the way upstream's does, so
// that it is only drawn on deliver(), and that counts the loads asked for.
function settingsSeed(window) {
    window.eval(`
        window.__settingsLoads = 0;

        function refreshDnsSettings() {
            window.__settingsLoads++;

            // as upstream: the form is hidden until the answer is drawn
            $("#divDnsSettings").hide();
            $("#divDnsSettingsLoader").show();

            var request = {};
            request.deliver = function () { request.success(); };
            request.success = function () {
                loadDnsSettings({});
                $("#divDnsSettingsLoader").hide();
                $("#divDnsSettings").show();
            };
            request.error = function () {
                $("#divDnsSettingsLoader").hide();
                $("#divDnsSettings").show();
            };

            HTTPRequest(request);
        }

        // as upstream: a load overwrites whatever the form holds
        function loadDnsSettings() {
            $("#txtDnsServerDomain").val("server.example");
        }
    `);
}

function clusterSettingsSeed(window) {
    clusterSeed(window);
    settingsSeed(window);
}

// jsdom does not compile inline handlers, so put back the two upstream's
// index.html gives Settings, as handler properties, which it does run
function settingsInlineHandlers(window) {
    window.$("#mainPanelTabListSettings").children("a")[0].onclick = function () { window.refreshDnsSettings(); };
    window.$("#optSettingsClusterNode")[0].onchange = function () { window.refreshDnsSettings(); };
}

async function bootSettings(cluster) {
    const w = await bootReady("/", cluster ? clusterSettingsSeed : settingsSeed);
    if (cluster)
        w.updateAllClusterNodeDropDowns();
    settingsInlineHandlers(w);
    startRouter(w);

    w.prompts = [];
    w.answer = false;
    w.confirm = function (text) { w.prompts.push(text); return w.answer; };

    w.$("#mainPanelTabListSettings").children("a")[0].click();
    deliver(w);
    await tick(5);   // the router re-reads the view after a load
    return w;
}

function editSettings(window) {
    window.$("#txtDnsServerDomain").val("edited.example").trigger("input");
}

const settingsEdits = (window) => window.$("#txtDnsServerDomain").val();

console.log("\nUnsaved Settings: Back to another sub tab keeps the edits");
{
    const w = await bootSettings(false);
    const general = url(w);
    w.$("#settingsTabListRecursion").children("a")[0].click();
    check("on a settings sub tab", url(w), "/?t=settings.recursion");

    editSettings(w);
    const loads = w.__settingsLoads;
    w.history.back();
    await tick(50);
    deliver(w);
    check("back to the first sub tab", url(w), general);
    check("which is on screen", w.$("#settingsTabListGeneral").hasClass("active"), true);
    check("without loading the settings again", w.__settingsLoads, loads);
    check("or asking", w.prompts.length, 0);
    check("the edits are still there", settingsEdits(w), "edited.example");

    w.$("#mainPanelTabListDashboard").children("a")[0].click();
    check("and leaving the tab still asks about them", w.prompts.length, 1);
    check("and stays when told not to leave", w.$("#mainPanelTabListSettings").hasClass("active"), true);
}

console.log("\nUnsaved Settings: Back to another sub tab on another node asks first");
{
    const w = await bootSettings(true);
    const first = w.$("#optSettingsClusterNode").val();
    const second = first === "ns1.c.example" ? "ns0.c.example" : "ns1.c.example";

    w.$("#settingsTabListRecursion").children("a")[0].click();
    w.$("#optSettingsClusterNode").val(second).trigger("change");
    deliver(w);
    await tick(5);
    const there = url(w);
    check("the node is in the URL", there, "/?t=settings.recursion&node=" + second);

    editSettings(w);
    const loads = w.__settingsLoads;
    w.history.back();
    await tick(50);
    await tick(50);   // and the hop that undoes it
    check("asks once", w.prompts.length, 1);
    check("declined: the address bar is where it was", url(w), there);
    check("as is the router", w.Router.current().t + "@" + w.Router.current().node, "settings.recursion@" + second);
    check("and the node", w.$("#optSettingsClusterNode").val(), second);
    check("and the sub tab", w.$("#settingsTabListRecursion").hasClass("active"), true);
    check("nothing is loaded", w.__settingsLoads, loads);
    deliver(w);
    check("the edits are still there", settingsEdits(w), "edited.example");

    w.answer = true;
    w.history.back();
    await tick(50);
    check("accepted: back it goes", url(w), "/?t=settings.general&node=" + first);
    check("to the node it was on", w.$("#optSettingsClusterNode").val(), first);
    check("whose settings are loaded", w.__settingsLoads, loads + 1);
    check("asking only the once", w.prompts.length, 2);
}

console.log("\nUnsaved Settings: Back to another tab, declined, stays");
{
    const w = await bootSettings(false);
    let dashboards = 0;
    w.refreshDashboard = function () { dashboards++; };

    const there = url(w);
    const position = w.history.state.i;
    editSettings(w);
    w.history.back();
    await tick(50);
    await tick(50);
    check("asks", w.prompts.length, 1);
    check("declined: still on Settings", w.$("#mainPanelTabListSettings").hasClass("active"), true);
    check("the address bar says so", url(w), there);
    check("as does the router", w.Router.current().t, "settings.general");
    check("at the same history entry", w.history.state.i, position);
    check("the dashboard is not loaded behind it", dashboards, 0);
    check("the edits are still there", settingsEdits(w), "edited.example");

    w.answer = true;
    w.history.back();
    await tick(50);
    check("accepted: back to the dashboard", url(w), "/?t=dashboard");
    check("which is loaded", dashboards, 1);
    check("which is on screen", w.$("#mainPanelTabListDashboard").hasClass("active"), true);
}

console.log("\nUnsaved Settings: clicking the Settings tab again asks before reloading");
{
    const w = await bootSettings(false);
    editSettings(w);
    const loads = w.__settingsLoads;

    w.$("#mainPanelTabListSettings").children("a")[0].click();
    check("asks", w.prompts.length, 1);
    check("declined: nothing is loaded", w.__settingsLoads, loads);
    deliver(w);
    check("the edits are still there", settingsEdits(w), "edited.example");

    w.$("#mainPanelTabListDashboard").children("a")[0].click();
    check("and are still guarded", w.prompts.length, 2);

    w.answer = true;
    w.$("#mainPanelTabListSettings").children("a")[0].click();
    check("accepted: the settings are loaded again", w.__settingsLoads, loads + 1);
    deliver(w);
    w.$("#mainPanelTabListDashboard").children("a")[0].click();
    check("with nothing left to ask about", w.prompts.length, 3);
}

console.log("\nUnsaved Settings: changing node asks before loading another node's settings");
{
    const w = await bootSettings(true);
    const first = w.$("#optSettingsClusterNode").val();
    const second = first === "ns1.c.example" ? "ns0.c.example" : "ns1.c.example";
    const there = url(w);
    editSettings(w);
    const loads = w.__settingsLoads;

    w.$("#optSettingsClusterNode").val(second).trigger("change");
    check("asks", w.prompts.length, 1);
    check("declined: the selector goes back", w.$("#optSettingsClusterNode").val(), first);
    check("nothing is loaded", w.__settingsLoads, loads);
    check("the URL keeps the node", url(w), there);
    deliver(w);
    check("the edits are still there", settingsEdits(w), "edited.example");
}

console.log("\nUnsaved Settings: changing node is not an edit");
{
    const w = await bootSettings(true);
    const first = w.$("#optSettingsClusterNode").val();
    const second = first === "ns1.c.example" ? "ns0.c.example" : "ns1.c.example";

    w.$("#optSettingsClusterNode").val(second).trigger("change");
    check("loads the node's settings", w.__pending.length, 1);
    w.__pending.shift().error();   // the node does not answer

    w.$("#mainPanelTabListDashboard").children("a")[0].click();
    check("leaving afterwards does not ask", w.prompts.length, 0);
    check("and leaves", w.$("#mainPanelTabListDashboard").hasClass("active"), true);
}

console.log("\nUnsaved Settings: signing out drops the edits, the next user is not asked about them");
{
    const w = await bootSettings(false);
    editSettings(w);
    const loads = w.__settingsLoads;

    // the session ends without a reload, and the next one starts on the
    // Dashboard, as upstream's showPageLogin()/showPageMain() leave the tabs
    w.showPageLogin();
    w.$(".nav-tabs li").removeClass("active");
    w.$(".tab-pane").removeClass("active");
    w.$("#mainPanelTabListDashboard").addClass("active");
    w.$("#mainPanelTabPaneDashboard").addClass("active");

    w.$("#mainPanelTabListSettings").children("a")[0].click();
    check("opening Settings does not ask", w.prompts.length, 0);
    check("the settings are loaded", w.__settingsLoads, loads + 1);
    deliver(w);
    check("the previous session's edits are gone", settingsEdits(w), "server.example");
}

// ------------------------------------------------- router and ux view guards

// Seeds for the section below. The shared stubs ignore checkDisplay, and the
// :visible shim only sees inline styles, so an inactive Bootstrap tab pane
// (hidden by a stylesheet rule) would still count as on screen. These put
// back upstream's early returns and the pane rule, for these tests only.
function guardSeed(window) {
    window.eval(`
        jQuery.expr.pseudos.visible = function (elem) {
            for (var e = elem; e && e.style; e = e.parentElement) {
                if (e.style.display === "none") return false;
                if (e.classList && e.classList.contains("tab-pane") && !e.classList.contains("active")) return false;
            }
            return true;
        };

        // as upstream dhcp.js: the Scopes tab's onclick asks with
        // checkDisplay, which is a no-op while a scope is open
        function refreshDhcpScopes(checkDisplay) {
            if (checkDisplay && ($("#divDhcpEditScope").css("display") != "none"))
                return;

            $("#divDhcpViewScopes").hide();
            $("#divDhcpEditScope").hide();

            var request = { deliver: function () { request.success(); } };
            request.success = function () { $("#divDhcpViewScopes").show(); };
            HTTPRequest(request);
        }

        function showEditDhcpScope(scopeName) {
            $("#divDhcpViewScopes").hide();
            $("#txtDhcpScopeName").attr("data-name", scopeName);
            $("#divDhcpEditScope").show();
        }
    ` + upstreamFunction("zone.js", "refreshZones"));
}

function guardClusterSeed(window) {
    clusterSeed(window);
    guardSeed(window);
}

function showTab(window, id) {
    window.$("#" + id).children("a").first().tab("show");
}

console.log("\nA node removed while Zones is not on screen");
{
    const w = await bootReady(undefined, guardClusterSeed);
    w.updateAllClusterNodeDropDowns();
    startRouter(w);
    w.refreshAdminTab = function () {};

    showTab(w, "mainPanelTabListZones");
    w.$("#optZonesClusterNode").val("ns0.c.example");
    w.__pending.length = 0;
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);
    check("the zone is open on ns0", url(w), "/?t=zones&zone=zone.com&node=ns0.c.example");

    showTab(w, "mainPanelTabListAdmin");
    w.sessionData.info.clusterNodes.shift();   // ns0 is removed on the Cluster page
    w.updateAllClusterNodeDropDowns();
    check("zone operations now read the fallback node", w.$("#optZonesClusterNode").val(), "ns2.c.example");
    check("the editor of ns0's copy is taken down", w.$("#divEditZone").css("display"), "none");
    check("and the zone list is reloaded from the fallback node",
        w.__pending.length === 1 && /^api\/zones\/list\?.*&node=ns2\.c\.example$/.test(w.__pending[0].url), true);
    check("without moving the URL off Administration", /^\/\?t=admin\./.test(url(w)), true);

    showTab(w, "mainPanelTabListZones");
    check("back on Zones, ns0's records are not up to be edited", w.$("#divEditZone").css("display"), "none");
}

console.log("\nClicking the tab that is already open keeps the view in the URL");
{
    const w = await bootReady(undefined, guardSeed);
    startRouter(w);

    showTab(w, "mainPanelTabListZones");
    w.__pending.length = 0;

    // on the list, the same click is a real reload, and still recorded
    w.$("#txtZonesFilterName").val("abc");
    w.refreshZones(true);
    check("the list reloads", w.__pending.length === 1 && /^api\/zones\/list\?/.test(w.__pending[0].url), true);
    check("and the URL follows it", url(w), "/?t=zones&fn=abc");
    w.__pending.length = 0;   // a real upstream request: nothing to deliver
    w.$("#txtZonesFilterName").val("");
    w.$("#divViewZonesLoader").hide();
    w.$("#divViewZones").show();

    w.showEditZone("example.com", 1, "", "");
    deliver(w);
    check("in the zone", url(w), "/?t=zones&zone=example.com");

    w.refreshZones(true);   // the Zones tab's own onclick
    check("upstream loads nothing", w.__pending.length, 0);
    check("the editor stays up", w.$("#divEditZone").css("display"), "block");
    check("and the URL keeps the zone", url(w), "/?t=zones&zone=example.com");

    // the same click while another zone is loading, both panes hidden
    w.showEditZone("other.com", 1, "", "");
    w.refreshZones(true);
    deliver(w);
    check("the zone that lands is the one recorded", url(w), "/?t=zones&zone=other.com");

    showTab(w, "mainPanelTabListDhcp");
    showTab(w, "dhcpTabListScopes");
    w.showEditDhcpScope("s1");
    check("in the scope", url(w), "/?t=dhcp.scopes&scope=s1");

    w.refreshDhcpScopes(true);   // the Scopes sub-tab's own onclick
    check("the scope stays up", w.$("#divDhcpEditScope").css("display"), "block");
    check("and the URL keeps the scope", url(w), "/?t=dhcp.scopes&scope=s1");

    w.refreshDhcpScopes();       // a real reload still lands on the list
    check("a reload of the scopes is still recorded", url(w), "/?t=dhcp.scopes");
}

console.log("\nA log file that opens late does not take over another tab");
{
    const w = await bootReady();
    startRouter(w);

    showTab(w, "mainPanelTabListLogs");
    w.viewLog("a.log");
    check("a log opened on Logs is recorded", url(w), "/?t=logs.view&f=a.log");

    showTab(w, "mainPanelTabListDashboard");
    w.viewLog("b.log");   // refreshLogFilesList's answer, after the user moved on
    check("one that opens after leaving Logs is not", url(w), "/?t=dashboard");
}

console.log("\nDNS Client Back restores the resolver too");
{
    const w = await bootReady();
    startRouter(w);
    const THIS_SERVER = "This Server {this-server}";

    showTab(w, "mainPanelTabListDnsClient");
    w.$("#txtDnsClientDomain").val("a.example");
    w.resolveQuery();
    check("a query on this server leaves the resolver out", url(w), "/?t=dnsclient&d=a.example");

    showTab(w, "mainPanelTabListDashboard");
    showTab(w, "mainPanelTabListDnsClient");
    w.$("#txtDnsClientNameServer").val("1.1.1.1");
    w.$("#txtDnsClientDomain").val("b.example");
    w.resolveQuery();
    check("one on another resolver names it", url(w), "/?t=dnsclient&s=1.1.1.1&d=b.example");

    w.history.back();
    await tick(50);
    w.history.back();
    await tick(50);
    check("back at the first query", url(w), "/?t=dnsclient&d=a.example");
    check("which is asked of this server again", w.$("#txtDnsClientNameServer").val(), THIS_SERVER);
}

// ------------------------------------------- search and zone row, per session

console.log("\nSigning out ends the search, and the next user starts clean");
{
    const w = await bootReady();
    startRouter(w);

    typeToSearch(w, "alpha");
    await tick(400);
    respond(w, searchResponse([
        { zone: "a.example", zoneType: "Primary", record: { name: "alpha.a.example", type: "A", rData: { ipAddress: "10.0.0.1" } } }
    ]));
    check("user A sees their results", w.$(".global-search-item").length, 1);

    // a second search still on its way when A signs out
    w.$("#txtGlobalSearch").val("alphabet").trigger("input");
    await tick(400);
    const inFlight = w.__pending.shift();
    check("a search is in flight", inFlight != null, true);

    w.showPageLogin();
    check("the box is emptied", w.$("#txtGlobalSearch").val(), "");
    check("the results are closed", w.$("#divGlobalSearchResults").is(":visible"), false);

    inFlight.success(searchResponse([
        { zone: "a.example", zoneType: "Primary", record: { name: "alphabet.a.example", type: "A", rData: { ipAddress: "10.0.0.2" } } }
    ]));
    check("an answer arriving after sign out is dropped", w.$(".global-search-item").length, 0);

    // B signs in without a reload, as a password login does
    w.sessionData = { token: "t2", username: "bob", info: w.sessionData.info };
    w.$("#txtGlobalSearch").val("alpha").trigger("focus");
    check("A's cached answer is not shown to B", w.$(".global-search-item").length, 0);
    await tick(400);
    check("B's box asks the server afresh", w.__pending.length, 1);
}

console.log("\nSigning out while a keystroke waits sends nothing");
{
    const w = await bootReady();
    startRouter(w);

    w.$("#txtGlobalSearch").val("secretzone").trigger("input");
    w.showPageLogin();
    await tick(400);
    check("the pending search is cancelled", w.__pending.length, 0);
}

console.log("\nThe zone row belongs to the signed in user");
{
    // the bare key is how the row was kept when it was per browser
    const w = await bootReady("/", (win) => {
        win.eval("function showPageMain() {}");
        win.localStorage.setItem("zoneUsage", JSON.stringify({ "legacy.example": { n: 2, t: 1 } }));
    });
    startRouter(w);

    check("the first user to sign in inherits the browser's row",
        w.UX.zoneUsage().join(","), "legacy.example");
    check("which is moved, not copied", w.localStorage.getItem("zoneUsage"), null);

    const visit = (zone) => {
        w.showEditZone(zone, 1, "", "");
        deliver(w);
        w.refreshZones(false, 1);
        deliver(w);
    };

    visit("admin.example");
    check("admin's row", w.UX.zoneUsage().sort().join(","), "admin.example,legacy.example");

    // sign out from inside a zone, so the zone is still "in view"
    w.showEditZone("admin.example", 1, "", "");
    deliver(w);
    w.showPageLogin();
    check("the row is emptied on sign out", w.$(".zone-chip").length, 0);

    w.sessionData = null;
    check("nobody signed in, no row", w.UX.zoneUsage().length, 0);

    w.sessionData = { token: "t2", username: "bob", info: { permissions: {} } };
    ["Dashboard", "Zones"].forEach((s) => w.sessionData.info.permissions[s] = { canView: true });
    w.showPageMain();
    check("bob does not see admin's zones", w.$(".zone-chip").length, 0);
    check("nor inherit the browser's row a second time", w.UX.zoneUsage().length, 0);

    visit("admin.example");
    visit("bob.example");
    check("bob's visits are his own", w.UX.zoneUsage().sort().join(","), "admin.example,bob.example");
    check("counted from his first visit",
        JSON.parse(w.localStorage.getItem("zoneUsage:bob"))["admin.example"].n, 1);

    w.showPageLogin();
    w.sessionData = { token: "t3", username: "admin", info: w.sessionData.info };
    w.showPageMain();
    check("admin gets their own row back on signing in",
        w.$("#divFrequentZones .zone-chip-open").map(function () { return w.$(this).attr("data-zone"); }).get().sort().join(","),
        "admin.example,legacy.example");
}

console.log("\nThe zone row follows a user who is renamed while signed in");
{
    const w = await bootReady();
    startRouter(w);

    w.showEditZone("alice.example", 1, "", "");
    deliver(w);
    w.refreshZones(false, 1);
    deliver(w);
    check("admin's row", w.UX.zoneUsage().join(","), "alice.example");

    // as upstream's saveUserDetails() does when an admin renames themselves
    w.sessionData.username = "admin2";
    check("the row is still there under the new name", w.UX.zoneUsage().join(","), "alice.example");
    check("kept under the new name", w.localStorage.getItem("zoneUsage:admin2") != null, true);
    check("and gone from the old one", w.localStorage.getItem("zoneUsage:admin"), null);

    // someone later given the old name signs in on this browser
    w.showPageLogin();
    w.sessionData = { token: "t2", username: "admin", info: w.sessionData.info };
    check("the old name's next holder starts empty", w.UX.zoneUsage().length, 0);
    check("and admin2's row is untouched", w.localStorage.getItem("zoneUsage:admin2") != null, true);
}

console.log("\nA rename followed by signing out keeps the row for the new name");
{
    const w = await bootReady();
    startRouter(w);

    w.showEditZone("alice.example", 1, "", "");
    deliver(w);
    w.refreshZones(false, 1);
    deliver(w);
    check("admin's row is stored", w.localStorage.getItem("zoneUsage:admin") != null, true);

    // upstream's saveUserDetails(): the name changes, then the modal closes
    w.$("#modalUserDetails").modal("show");
    w.sessionData.username = "admin2";
    w.$("#modalUserDetails").modal("hide");
    check("the row moves as the modal closes", w.localStorage.getItem("zoneUsage:admin2") != null, true);
    check("leaving nothing under the old name", w.localStorage.getItem("zoneUsage:admin"), null);

    // upstream's logout() drops sessionData before showPageLogin()
    const info = w.sessionData.info;
    w.sessionData = null;
    w.showPageLogin();
    w.sessionData = { token: "t2", username: "admin2", info: info };
    check("signing in under the new name finds the row", w.UX.zoneUsage().join(","), "alice.example");
}

console.log("\nPasswords in record data are never shown");
{
    const w = await bootReady();
    startRouter(w);

    typeToSearch(w, "fwd");
    await tick(400);
    respond(w, searchResponse([
        { zone: "fwd.example", zoneType: "Forwarder", record: { name: "fwd.example", type: "FWD", rData: {
            protocol: "Udp", forwarder: "192.0.2.53", proxyType: "Socks5", proxyAddress: "proxy.example",
            proxyPort: 1080, proxyUsername: "proxyuser", proxyPassword: "hunter2" } } }
    ]));
    const meta = w.$(".global-search-meta").text();
    check("the forwarder is shown", meta.indexOf("192.0.2.53") > -1, true);
    check("the proxy password is not", meta.indexOf("hunter2"), -1);

    // the zone filter must not find a record by it either: that would be an
    // oracle for a value upstream's own table masks
    w.__zoneRecords = [
        { name: "zone.com", type: "FWD", ttl: 3600, rData: { forwarder: "192.0.2.53", proxyUsername: "proxyuser", proxyPassword: "hunter2" }, comments: "" }
    ];
    w.showEditZone("zone.com", 1, "", "");
    deliver(w);
    w.$("#txtEditZoneFilterName").val("hunter2").trigger("input");
    await tick(300);
    check("the zone filter does not match on it", shownRecords(w).length, 0);
}

console.log("\nA cleared or dismissed search stays closed");
{
    const w = await bootReady();
    startRouter(w);

    w.$("#txtGlobalSearch").val("api").trigger("input");
    w.$("#lnkGlobalSearchClear")[0].click();
    await tick(400);
    check("clearing during the debounce sends nothing", w.__pending.length, 0);
    w.__pending.length = 0;

    w.$("#txtGlobalSearch").val("api").trigger("input");
    await tick(400);
    const escaped = w.__pending.pop();
    w.__pending.length = 0;
    pressIn(w, "#txtGlobalSearch", { which: 27 });
    escaped.success(searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "api.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } }
    ]));
    check("an answer after Escape does not reopen the results",
        w.$("#divGlobalSearchResults").is(":visible"), false);

    w.$("#txtGlobalSearch").val("apis").trigger("input");
    await tick(400);
    const clickedAway = w.__pending.pop();
    w.__pending.length = 0;
    w.$("body").trigger(w.jQuery.Event("mousedown", { target: w.document.body }));
    clickedAway.success(searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "apis.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } }
    ]));
    check("nor does one after clicking elsewhere",
        w.$("#divGlobalSearchResults").is(":visible"), false);

    w.$("#txtGlobalSearch").val("apis").trigger("input");
    pressIn(w, "#txtGlobalSearch", { which: 27 });
    await tick(400);
    check("Escape during the debounce sends nothing", w.__pending.length, 0);
}

console.log("\nEnter never opens a result for older text");
{
    const w = await bootReady();
    startRouter(w);

    typeToSearch(w, "api");
    await tick(400);
    respond(w, searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "api.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } }
    ]));
    const before = url(w);

    // another keystroke, and Enter before its debounce has run
    w.$("#txtGlobalSearch").val("apx").trigger("input");
    pressIn(w, "#txtGlobalSearch", { which: 13 });
    check("the old first result is not opened", url(w), before);
    check("the box keeps its text", w.$("#txtGlobalSearch").val(), "apx");
    check("the current text is searched for at once",
        w.__pending.length === 1 && /[?&]q=apx&/.test(w.__pending[0].url), true);

    await tick(400);
    check("and not a second time when the debounce would have fired", w.__pending.length, 1);

    respond(w, searchResponse([
        { zone: "apx.example", zoneType: "Primary", record: { name: "www.apx.example", type: "A", rData: { ipAddress: "10.0.0.2" } } }
    ]));
    pressIn(w, "#txtGlobalSearch", { which: 13 });
    deliver(w);
    check("Enter on the fresh results opens them", url(w), "/?t=zones&zone=apx.example&fn=%3Dwww&ft=A");
}

console.log("\nResults are tied to the node they were asked of");
{
    const w = await bootCluster();
    const node = w.$("#optZonesClusterNode").val();
    const other = w.$("#optZonesClusterNode option").filter(function () { return this.value !== node && this.value !== "cluster"; }).first().val();
    check("two nodes to choose from", (node != null) && (other != null) && (node !== other), true);

    typeToSearch(w, "api");
    await tick(400);
    respond(w, searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "api.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } }
    ]));
    pressIn(w, "#txtGlobalSearch", { which: 27 });

    w.$("#optZonesClusterNode").val(other);
    w.$("#txtGlobalSearch").trigger("focus");
    check("focusing the box does not show the old node's results", w.$(".global-search-item").length, 0);
    await tick(400);
    const fresh = w.__pending.filter((r) => /records\/search/.test(r.url || ""));
    check("it asks the node now selected",
        fresh.length === 1 && fresh[0].url.endsWith("&node=" + encodeURIComponent(other)), true);
    w.__pending.length = 0;

    // and an answer asked of one node, landing after the switch, is dropped
    w.$("#txtGlobalSearch").val("apis").trigger("input");
    await tick(400);
    const late = w.__pending.filter((r) => /records\/search/.test(r.url || ""))[0];
    w.__pending.length = 0;
    w.$("#optZonesClusterNode").val(node);
    late.success(searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "apis.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } }
    ]));
    check("another node's late answer is not drawn", w.$(".global-search-item").length, 0);
}

console.log("\nHighlighting works on the text, not on its html");
{
    const w = await bootReady();
    startRouter(w);

    typeToSearch(w, "amp");
    await tick(400);
    respond(w, searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "<script>amp</script>.example.com", type: "TXT", rData: { text: "a&b amp" } } }
    ]));
    check("an ampersand is not split by a match on \"amp\"",
        w.$(".global-search-meta").text().indexOf("a&b amp") === 0, true);
    check("the match is still highlighted",
        w.$(".global-search-meta .global-search-hit").first().text(), "amp");
    check("record data stays text", w.$("#divGlobalSearchResults script").length, 0);
    check("shown as written", w.$(".global-search-item .global-search-name").text(), "<script>amp</script>.example.com");

    // a query that is all wildcards highlights nothing and must still encode
    w.$("#txtGlobalSearch").val("*?").trigger("input");
    await tick(400);
    respond(w, searchResponse([
        { zone: "example.com", zoneType: "Primary", record: { name: "<img src=x onerror=alert(1)>.example.com", type: "A", rData: { ipAddress: "<b>10.0.0.1</b>" } } }
    ]));
    check("with nothing to highlight it is still encoded",
        w.$("#divGlobalSearchResults img").length + w.$("#divGlobalSearchResults b").length, 0);
    check("and still readable", w.$(".global-search-meta").text().indexOf("<b>10.0.0.1</b>") === 0, true);
}

// ------------------------------------------------- global search: truncation

console.log("\nThe record count's \"+\" follows the record list, not the zone list");
{
    const record = { zone: "example.com", zoneType: "Primary", record: { name: "api.example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } };
    const zone = { name: "api.example", type: "Primary", disabled: false };

    const recordsHeader = async (response) => {
        const w = await bootReady();
        startRouter(w);
        typeToSearch(w, "api");
        await tick(400);
        respond(w, { response: response });
        return w.$(".global-search-group").last().text();
    };

    // the regression: a full zones list put a "+" on a complete record list
    check("a full zones list leaves the record count alone",
        await recordsHeader({ truncated: true, zonesTruncated: true, recordsTruncated: false, zones: [zone], results: [record] }),
        "Records (1)");
    check("more records than shown gets the \"+\"",
        await recordsHeader({ truncated: true, zonesTruncated: false, recordsTruncated: true, zones: [], results: [record] }),
        "Records (1+)");
    // a cluster node on an older build answers without the per-list flags
    check("a server without recordsTruncated falls back to truncated",
        await recordsHeader({ truncated: true, zones: [], results: [record] }),
        "Records (1+)");
}

console.log("\nA search the server stopped for time says so, rather than claiming a cap or no match");
{
    const record = (i) => ({ zone: "example.com", zoneType: "Primary", record: { name: "api" + i + ".example.com", type: "A", rData: { ipAddress: "10.0.0.1" } } });
    const records = (n) => Array.from({ length: n }, (_, i) => record(i));

    const statusOf = async (response) => {
        const w = await bootReady();
        startRouter(w);
        typeToSearch(w, "api");
        await tick(400);
        respond(w, { response: response });
        return w.$("#divGlobalSearchResults .global-search-status").last().text();
    };

    const stopped = { truncated: true, zonesTruncated: false, recordsTruncated: true, zonesSearched: 120, totalZones: 900 };

    check("stopped with nothing found is not \"no match\"",
        await statusOf(Object.assign({ zones: [], results: [] }, stopped)),
        "Nothing matched “api” in the 120 of 900 zones searched before the search ran out of time.");
    check("stopped with a few found does not claim the first 50",
        await statusOf(Object.assign({ zones: [], results: records(3) }, stopped)),
        "The search ran out of time after 120 of 900 zones. The rest may hold more matches.");
    check("stopped in the zone list, before any zone's records were read",
        await statusOf({ truncated: true, zonesTruncated: true, recordsTruncated: true, zonesSearched: 0, totalZones: 0, zones: [], results: [] }),
        "Nothing matched “api” before the search ran out of time. Not every zone was searched.");
    check("a full list is still the first 50",
        await statusOf({ truncated: true, zonesTruncated: false, recordsTruncated: true, zonesSearched: 3, totalZones: 900, zones: [], results: records(50) }),
        "Showing the first 50 matches. Narrow the search to see the rest.");
    check("a finished search with nothing found is still \"no match\"",
        await statusOf({ truncated: false, zonesTruncated: false, recordsTruncated: false, zonesSearched: 900, totalZones: 900, zones: [], results: [] }),
        "No zones or records matched “api”.");
}

// ------------------------------------------------------------------- result

}

main().then(() => {
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
}).catch((e) => {
    console.error(e);
    process.exit(1);
});
