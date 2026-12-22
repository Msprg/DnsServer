/*
Technitium DNS Server
Copyright (C) 2026  Shreyas Zare (shreyas@technitium.com)

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.

*/

//
// Small quality of life additions that do not belong to any one screen:
//
//   - copy to clipboard buttons
//   - a row of the zones the signed in user opens most often
//   - remembering how many rows per page the user likes
//   - a warning before walking away from unsaved DNS settings
//   - cluster node selectors that stay where the user put them, and a zone
//     editor that can move to another node without losing the user's place
//   - dashboard drill-downs that keep the dashboard's node and time range
//
// Like the router, this file wraps the existing view functions from the
// outside rather than editing them, so that upstream changes stay mergeable.
//

var UX = (function () {
    "use strict";

    var RECENT_ZONES_KEY = "recentZones"; //superseded by ZONE_USAGE_KEY; read once, to migrate
    var ZONE_USAGE_KEY = "zoneUsage"; //per user: stored as "zoneUsage:<username>"; the bare key is read once, to migrate
    var ZONE_USAGE_MAX = 50; //entries kept in storage
    var ZONE_CHIPS_MAX = 6; //chips offered; how many are actually shown is down to the width of the row

    var settingsDirty = false;

    //The zone the editor is showing, or null while the zone list is up. Doubles
    //as the guard that stops a single visit being counted once per page and
    //filter change, and as the chip to mark as the one you are looking at.
    var zoneInView = null;

    //Zone types that cannot be edited where they are. On a cluster every zone
    //the primary node owns shows up as one of these on each secondary node.
    var READ_ONLY_ZONE_TYPES = ["Secondary", "SecondaryForwarder", "SecondaryCatalog"];

    var nodeSwitch = null; //the editor node switch waiting for its preflight, if any
    var pendingScroll = null; //{ zone, y } to put back once the editor has reloaded
    var switchRollback = null; //where to return to if the zone fails to load on the node just switched to
    var requestedZone = null; //the zone asked for by the zone load whose answer is being drawn
    var listRowsNode = null; //node the zone list's rows were last asked for
    var listPosition = null; //where the zone list was when a zone was opened from it
    var recordFormTarget = null; //{ zone, node } the Add/Edit Record form was opened for

    // ----------------------------------------------------------- clipboard

    function copyText(text, objBtn) {
        function done(ok) {
            if (objBtn == null)
                return;

            var button = $(objBtn);
            var original = button.attr("data-original-title-text");

            if (original == null) {
                original = button.html();
                button.attr("data-original-title-text", original);
            }

            button.html(ok ? "copied" : "failed");
            button.toggleClass("copied", ok);

            setTimeout(function () {
                button.html(original);
                button.removeClass("copied");
            }, 1200);
        }

        //navigator.clipboard is only available on secure origins, and this
        //console is very often reached over plain http on a LAN address
        if ((navigator.clipboard != null) && window.isSecureContext) {
            navigator.clipboard.writeText(text).then(function () {
                done(true);
            }, function () {
                done(legacyCopy(text));
            });

            return;
        }

        done(legacyCopy(text));
    }

    function legacyCopy(text) {
        var textarea = document.createElement("textarea");

        textarea.value = text;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.top = "-1000px";
        textarea.style.opacity = "0";

        document.body.appendChild(textarea);

        var ok = false;

        try {
            textarea.select();
            textarea.setSelectionRange(0, textarea.value.length);
            ok = document.execCommand("copy");
        }
        catch (e) {
            ok = false;
        }
        finally {
            document.body.removeChild(textarea);
        }

        return ok;
    }

    // ------------------------------------------------------- markup injection

    //Every piece of markup this fork adds is injected here rather than written
    //into index.html, so that the fork's diff against upstream stays limited to
    //the four asset tags in <head>. Each anchor below is an element id that
    //upstream JS itself depends on, which makes them about as stable as
    //anything in that file. If an anchor ever disappears the feature quietly
    //does not appear, rather than breaking the console.
    function injectMarkup() {
        //the global search box, in the page header
        var updateLink = $("#lnkUpdateAvailable");

        if (updateLink.length > 0) {
            updateLink.css("margin-right", "10px").after(
                '<div id="divGlobalSearch" class="global-search">' +
                '<input type="text" id="txtGlobalSearch" class="form-control" placeholder="Search zones &amp; records..." maxlength="255" autocomplete="off" spellcheck="false" aria-label="Search zones and records" />' +
                '<span id="lnkGlobalSearchClear" class="global-search-clear" title="Clear search">&times;</span>' +
                '<div id="divGlobalSearchResults" class="global-search-results"></div>' +
                '</div>');
        }

        //Most used zones, sharing the zone list's button row.
        //
        //Inserted after the buttons, not before: they are float:right, and the
        //row's stylesheet relies on following that float so it is handed only
        //the width the buttons leave over. See .frequent-zones in css/ux.css.
        var zonesButtons = $("#optZonesClusterNode").closest(".pull-right");

        if (zonesButtons.length > 0)
            zonesButtons.after('<div id="divFrequentZones" class="frequent-zones"></div>');

        //and again inside the zone editor, so switching zones does not mean
        //going back to the list first. That bar is floated on both sides - Back
        //on the left, the cluster node selector on the right - and the same
        //block formatting context fits between them.
        var editorNode = $("#optEditZoneClusterNode").closest(".pull-right");

        if (editorNode.length > 0)
            editorNode.after('<div id="divFrequentZonesEditor" class="frequent-zones frequent-zones-editor"></div>');

        //Says so when the open zone is a read-only copy, and offers the node
        //where it can be edited. Sits between the editor's top bar and the
        //zone title; empty and hidden until updateZoneNodeBanner() fills it.
        if (editorNode.length > 0)
            editorNode.parent().after('<div id="divZoneNodeBanner" class="zone-node-banner" style="display: none;"></div>');

        //which node a dashboard drill-down ended up on; see showLogsNodeNotice()
        $('<div id="divLogsNodeNotice" class="logs-node-notice" style="display: none;"></div>').insertBefore("#frmQueryLogs");

        //"search inside the zones instead" hint, above the zone table
        $('<div id="divZonesSearchHint" class="zones-search-hint" style="display: none;"></div>').insertBefore("#tableZones");

        //Restore Settings overwrites config on disk and, with the pre-ticked
        //option, deletes the existing files first. That is behind a blue
        //btn-primary, which reads as "the safe default action". The tick itself
        //is left alone - it decides what a restore means, and that is upstream's
        //call - but the button is made to look like what it does.
        $("#btnRestoreSettings").removeClass("btn-primary").addClass("btn-danger");

        //copy buttons on the values that get copied most often
        addCopyButton($("#lblCreateApiTokenOutputToken"), "after", "#lblCreateApiTokenOutputToken", "copy token", "margin-left: 0; margin-top: 4px;");
        addCopyButton($("#btnDeleteCachedZone"), "after", "#preCachedZoneViewerBody", "copy", null);
        addCopyButton($("#btnDeleteLog"), "after", "#preLogViewerBody", "copy", null);
        addCopyButton($("#preDnsClientFinalResponse"), "before", "#preDnsClientFinalResponse", "copy", "float: right; margin: 0 0 4px 0;");
    }

    function addCopyButton(anchor, position, targetSelector, label, style) {
        if (anchor.length === 0)
            return;

        var html = '<button type="button" class="copy-btn" data-copy-target="' + targetSelector + '" title="Copy to clipboard"' +
            (style == null ? "" : ' style="' + style + '"') + '>' + label + '</button>';

        if (position === "before")
            anchor.before(html);
        else
            anchor.after(html);
    }

    //The DNSSEC "View DS Info" table is built by upstream zone.js, so rather
    //than editing that function the cells are made click to copy. This depends
    //only on the tbody id, not on the row markup.
    function initDsClickToCopy() {
        $(document).on("click", "#tableDnssecViewDsBody td[style*='word-break']", function () {
            var text = $(this).text().replace(/^\s*Public Key\s*/, "").trim();

            if (text === "")
                return;

            copyText(text, null);
            showAlert("success", "Copied!", "Copied to the clipboard.", $("#divDnssecViewDsAlert"));
        });

        $(document).on("mouseenter", "#tableDnssecViewDsBody td[style*='word-break']", function () {
            $(this).css("cursor", "pointer").attr("title", "Click to copy");
        });
    }

    //any element with class copy-btn copies either the literal text in
    //data-copy-text or the text content of the element in data-copy-target
    function initClipboard() {
        $(document).on("click", ".copy-btn", function (e) {
            e.preventDefault();

            var button = $(this);
            var text = button.attr("data-copy-text");

            if (text == null) {
                var target = button.attr("data-copy-target");

                if (target != null) {
                    var element = $(target);
                    text = element.is("input, textarea, select") ? element.val() : element.text();
                }
            }

            if ((text == null) || (text === ""))
                return;

            copyText(text, this);
        });
    }

    // ----------------------------------------------------- most used zones

    //The row belongs to whoever is signed in, not to the browser: users share
    //a console tab, and upstream signs the next one in without reloading the
    //page. Null while nobody is, which leaves the row empty and storage alone.
    function zoneUsageKey() {
        if ((typeof sessionData === "undefined") || (sessionData == null) || (typeof sessionData.username !== "string") || (sessionData.username === ""))
            return null;

        followUsernameChange(sessionData.token, sessionData.username);
        return ZONE_USAGE_KEY + ":" + sessionData.username;
    }

    //Upstream changes sessionData.username in place when the signed in user
    //is renamed (an admin renaming themselves, or the profile re-read after a
    //rename elsewhere). Same session, new name: the row moves with the user,
    //so it is not left behind for whoever gets the old name next.
    var zoneUsageOwner = null; //{ token, username } the row was last read for

    function followUsernameChange(token, username) {
        var owner = zoneUsageOwner;
        zoneUsageOwner = { token: token, username: username };

        if ((owner == null) || (token == null) || (owner.token !== token) || (owner.username === username))
            return;

        try {
            var oldKey = ZONE_USAGE_KEY + ":" + owner.username;
            var stored = localStorage.getItem(oldKey);

            if (stored != null) {
                //anything kept under the new name belonged to an earlier holder of it
                localStorage.setItem(ZONE_USAGE_KEY + ":" + username, stored);
                localStorage.removeItem(oldKey);
            }
        }
        catch (e) {
            //storage disabled; the feature is optional
        }
    }

    function parseZoneUsage(key) {
        var usage = null;

        try {
            usage = JSON.parse(localStorage.getItem(key));
        }
        catch (e) {
            usage = null;
        }

        if ((usage != null) && (typeof usage === "object") && !Array.isArray(usage))
            return usage;

        return null;
    }

    //{ "example.com": { n: <times opened>, t: <last opened, ms> } }
    function readZoneUsage() {
        var key = zoneUsageKey();

        if (key == null)
            return {};

        var usage = parseZoneUsage(key);

        if (usage != null)
            return usage;

        return migrateBrowserZoneUsage();
    }

    //Before the row was per user it was kept under the bare key, for the whole
    //browser. There is no telling whose visits those were, so the first user
    //to sign in here inherits them and the bare key goes: handing a copy to
    //every user would keep the leak going, and dropping it would empty the row
    //for the usual case of one person on their own browser.
    function migrateBrowserZoneUsage() {
        var usage = parseZoneUsage(ZONE_USAGE_KEY);

        if (usage == null)
            return migrateRecentZones();

        try {
            localStorage.removeItem(ZONE_USAGE_KEY);
        }
        catch (e) {
            //nothing to remove
        }

        writeZoneUsage(usage);
        return usage;
    }

    //this row replaced a dropdown that kept a plain most-recent-first list;
    //carry it over so the chips are useful immediately rather than in a week
    function migrateRecentZones() {
        var usage = {};

        try {
            var stored = JSON.parse(localStorage.getItem(RECENT_ZONES_KEY));

            if (Array.isArray(stored)) {
                for (var i = 0; i < stored.length; i++) {
                    //ordinals, not real timestamps: every migrated zone should lose
                    //a tie against one that has actually been opened since
                    if ((typeof stored[i] === "string") && (stored[i] !== ""))
                        usage[stored[i]] = { n: 1, t: stored.length - i };
                }
            }

            localStorage.removeItem(RECENT_ZONES_KEY);
            writeZoneUsage(usage);
        }
        catch (e) {
            //nothing to carry over
        }

        return usage;
    }

    function writeZoneUsage(usage) {
        var key = zoneUsageKey();

        if (key == null)
            return; //nobody signed in to keep it for

        try {
            localStorage.setItem(key, JSON.stringify(usage));
        }
        catch (e) {
            //storage full or disabled; the feature is optional
        }
    }

    //Most used first, most recent breaking ties, name last so the order is
    //never arbitrary. Ranking by count rather than by recency is what makes
    //this row worth aiming at: it only reorders when one zone genuinely
    //overtakes another, so a chip stays where the user last saw it.
    function rankZones(usage) {
        var names = [];

        for (var name in usage) {
            if ((usage[name] != null) && (usage[name].n > 0))
                names.push(name);
        }

        names.sort(function (a, b) {
            if (usage[b].n !== usage[a].n)
                return usage[b].n - usage[a].n;

            if (usage[b].t !== usage[a].t)
                return (usage[b].t || 0) - (usage[a].t || 0);

            return a.localeCompare(b);
        });

        return names;
    }

    function pruneZoneUsage(usage) {
        var names = rankZones(usage);

        if (names.length <= ZONE_USAGE_MAX)
            return usage;

        var pruned = {};

        for (var i = 0; i < ZONE_USAGE_MAX; i++)
            pruned[names[i]] = usage[names[i]];

        return pruned;
    }

    function rememberZone(zone) {
        if ((zone == null) || (zone === ""))
            return;

        //showEditZonePage also fires on every page and filter change inside a
        //zone, and counting those would make one long session look like heavy
        //use. Cleared when the zone list comes back, so reopening counts again.
        if (zone === zoneInView)
            return;

        zoneInView = zone;

        var usage = readZoneUsage();
        var entry = usage[zone];

        usage[zone] = { n: ((entry == null) || !(entry.n > 0)) ? 1 : entry.n + 1, t: Date.now() };

        writeZoneUsage(pruneZoneUsage(usage));
        renderZoneChips();
    }

    function forgetZone(zone) {
        var usage = readZoneUsage();

        delete usage[zone];

        if (zone === zoneInView)
            zoneInView = null;

        writeZoneUsage(usage);
        renderZoneChips();
    }

    function renderZoneChips() {
        var rows = $(".frequent-zones");

        if (rows.length === 0)
            return;

        var usage = readZoneUsage();
        var names = rankZones(usage);
        var html = "";

        //How many of these are actually visible is left to the stylesheet: the
        //cluster node selector beside the buttons is up to 250px wide and only
        //present on a cluster, so there is no fixed number that is right. The
        //row is one chip tall and clips whatever wraps past it.
        for (var i = 0; (i < names.length) && (i < ZONE_CHIPS_MAX); i++) {
            var times = usage[names[i]].n;
            var here = (zoneInView != null) && (names[i] === zoneInView);

            html += "<span class=\"zone-chip" + (here ? " active" : "") + "\">" +
                "<a href=\"#\" class=\"zone-chip-open\" data-zone=\"" + htmlEncode(names[i]) + "\" title=\"" + htmlEncode(names[i]) + " &mdash; opened " + times + (times === 1 ? " time" : " times") + "\">" + htmlEncode(names[i]) + "</a>" +
                "<a href=\"#\" class=\"zone-chip-forget\" data-zone=\"" + htmlEncode(names[i]) + "\" title=\"Remove " + htmlEncode(names[i]) + " from this row\">&times;</a>" +
                "</span>";
        }

        rows.html(html);
    }

    function initZoneChips() {
        $(document).on("click", ".zone-chip-open", function (e) {
            e.preventDefault();
            openZone($(this).attr("data-zone"));
        });

        $(document).on("click", ".zone-chip-forget", function (e) {
            e.preventDefault();
            e.stopPropagation();
            forgetZone($(this).attr("data-zone"));
        });

        renderZoneChips();

        //Both of upstream's renames of the signed in user land in a modal
        //(User Details' save, My Profile's re-read), so look for a new name as
        //it closes, before a sign out or reload can leave the row behind.
        $(document).on("hide.bs.modal", function () {
            try {
                zoneUsageKey();
            }
            catch (e) {
                //the row is optional
            }
        });

        //The row is drawn at page load, before anyone signs in, so it fills
        //in once someone has. On sign out it is emptied: the next user gets
        //their own row, and the zone left open is not a visit of theirs.
        var originalShowPageLogin = window.showPageLogin;

        if (typeof originalShowPageLogin === "function") {
            window.showPageLogin = function () {
                try {
                    zoneInView = null;
                    zoneUsageOwner = null;
                    $(".frequent-zones").empty();
                }
                catch (e) {
                    //never stand between the user and the login page
                }

                return originalShowPageLogin.apply(this, arguments);
            };
        }

        var originalShowPageMain = window.showPageMain;

        if (typeof originalShowPageMain === "function") {
            window.showPageMain = function () {
                var result = originalShowPageMain.apply(this, arguments);

                try {
                    renderZoneChips();
                }
                catch (e) {
                    //the row is optional
                }

                return result;
            };
        }
    }

    function openZone(zone) {
        if (!$("#mainPanelTabListZones").is(":visible"))
            return;

        $("#mainPanelTabListZones").children("a").first().tab("show");
        showEditZone(zone, 1, "", "");
    }

    // ------------------------------------------------------ newest answer wins

    //Upstream never cancels a request and never checks which request an answer
    //belongs to: ask for a zone on one node, then on another, and whichever
    //answers last is what ends up on screen - under a selector, and a URL,
    //naming the other. With the node now switchable from more places that
    //stops being a curiosity.
    //
    //Returns `original` wrapped so that, within a group, only the answer to
    //the most recent request is delivered. Works without touching upstream by
    //swapping the global HTTPRequest for a pass-through for the span of the
    //call: upstream issues its request synchronously from inside it. A call
    //that issues no request (several return early) supersedes nothing.
    //
    //hooks, all optional, each handed whatever before() returned:
    //  before(args...)  runs first, with the call's arguments
    //  accept(context)  false drops an answer that is no longer wanted
    //  success(context) runs just before upstream's success callback
    //  error(context)   runs just after upstream's error callback
    var requestGroups = {};

    function latestOnly(original, group, hooks) {
        var state = requestGroups[group];

        if (state == null)
            state = requestGroups[group] = { sequence: 0, pending: 0 };

        if (hooks == null)
            hooks = {};

        return function () {
            var http = window.HTTPRequest;

            if (typeof http !== "function")
                return original.apply(this, arguments);

            var context = hooks.before == null ? null : hooks.before.apply(this, arguments);
            var mine = 0;

            function wanted() {
                if (mine !== state.sequence)
                    return false;

                state.pending = 0;

                return (hooks.accept == null) || (hooks.accept(context) !== false);
            }

            window.HTTPRequest = function (options) {
                if ((options != null) && (typeof options === "object") && (typeof options.success === "function")) {
                    if (mine === 0) {
                        mine = ++state.sequence;
                        state.pending = mine;
                    }

                    var success = options.success;
                    var error = options.error;

                    options.success = function () {
                        if (!wanted())
                            return;

                        if (hooks.success != null)
                            hooks.success(context);

                        return success.apply(this, arguments);
                    };

                    options.error = function () {
                        if (!wanted())
                            return;

                        var result = typeof error === "function" ? error.apply(this, arguments) : undefined;

                        if (hooks.error != null)
                            hooks.error(context);

                        return result;
                    };
                }

                return http.apply(this, arguments);
            };

            try {
                return original.apply(this, arguments);
            }
            finally {
                window.HTTPRequest = http;
            }
        };
    }

    function wrapLatestOnly(name, group, hooks) {
        if (typeof window[name] === "function")
            window[name] = latestOnly(window[name], group, hooks);
    }

    function initLatestOnly() {
        wrapLatestOnly("refreshDashboard", "dashboard");
        wrapLatestOnly("refreshDnsSettings", "settings");
        wrapLatestOnly("queryLogs", "queryLogs");

        //js/dhcp.js pins its node selector once a scope is on screen, because
        //Save reads it again - but only once the scope has arrived. A scope
        //that arrives after the node was changed would be pinned to, and
        //saved to, the wrong one.
        wrapLatestOnly("showEditDhcpScope", "dhcpScope", {
            before: function () {
                return { node: $("#optDhcpClusterNode").val() };
            },

            accept: function (context) {
                return $("#optDhcpClusterNode").val() === context.node;
            }
        });

        //Picking another node while a query is still out: upstream only asks
        //again when a result is already on screen, so the answer on its way
        //would be drawn under the new node's name. Ask again; the wrapper
        //above then drops the old answer.
        $("#optLogsClusterNode").on("change", function () {
            if ((requestGroups.queryLogs == null) || (requestGroups.queryLogs.pending === 0))
                return;

            setTimeout(function () {
                if ($("#logsTabListQueryLogs").hasClass("active") && $("#mainPanelTabListLogs").hasClass("active") &&
                    (requestGroups.queryLogs.pending !== 0) && (typeof queryLogs === "function"))
                    queryLogs();
            }, 0);
        });
    }

    // -------------------------------------------------------- cluster nodes

    function clusterInfo() {
        if ((typeof sessionData === "undefined") || (sessionData == null) || (sessionData.info == null))
            return null;

        if (!sessionData.info.clusterInitialized || !Array.isArray(sessionData.info.clusterNodes))
            return null;

        return sessionData.info;
    }

    function primaryNodeName() {
        var info = clusterInfo();

        if (info == null)
            return null;

        for (var i = 0; i < info.clusterNodes.length; i++) {
            if (info.clusterNodes[i].type === "Primary")
                return info.clusterNodes[i].name;
        }

        return null;
    }

    function hasOption(select, value) {
        return select.children("option").filter(function () {
            return this.value === value;
        }).length > 0;
    }

    //"" and "." are both the root zone; names compare case insensitively
    function normalizeZoneName(zone) {
        if (zone == null)
            return "";

        zone = String(zone).trim().toLowerCase();

        if ((zone === "") || (zone === "."))
            return ".";

        if (zone.charAt(zone.length - 1) === ".")
            zone = zone.substring(0, zone.length - 1);

        //the server works in ASCII, so a name typed or bookmarked in Unicode
        //has to be brought to the same form before the two can be compared
        if (/[^\x00-\x7f]/.test(zone)) {
            try {
                zone = new URL("http://" + zone).hostname;
            }
            catch (e) {
                //compared as it is
            }
        }

        return zone;
    }

    //Upstream rebuilds all ten node selectors together - on every Settings load
    //and save, on every visit to Administration > Cluster, on login - and for
    //Dashboard and Settings it re-applies whatever value is in localStorage
    //rather than what the selector is showing. localStorage is shared by every
    //tab of the browser, so picking a node in one tab moved the selector in
    //another the next time anything there triggered a rebuild: the selector
    //"changing on its own".
    //
    //A rebuild is about the list of nodes, not about the choice, so the choice
    //is put back afterwards. localStorage still seeds a selector that has no
    //value yet, which is the fresh page load it was meant for.
    function initNodeSelectors() {
        var original = window.updateAllClusterNodeDropDowns;

        if (typeof original !== "function")
            return;

        window.updateAllClusterNodeDropDowns = function () {
            var before = {};

            $(".cluster-node-dropdown").each(function () {
                if ((this.id !== "") && (this.value != null) && (this.value !== ""))
                    before[this.id] = this.value;
            });

            var result = original.apply(this, arguments);

            try {
                var info = clusterInfo();
                var zonesNodeGone = null;

                if (info != null) {
                    $(".cluster-node-dropdown").each(function () {
                        var wanted = before[this.id];
                        var select = $(this);

                        //the node the URL names, for a view the router has yet
                        //to open, outranks what the selector held before
                        var routed = (typeof Router !== "undefined") && (typeof Router.pendingNode === "function") ? Router.pendingNode(this.id) : null;

                        if ((routed != null) && hasOption(select, routed)) {
                            select.val(routed);
                            return;
                        }

                        if (wanted == null)
                            return;

                        if (hasOption(select, wanted)) {
                            select.val(wanted);
                            return;
                        }

                        //The node is gone. Upstream falls back to the first node
                        //in the list, which is whichever sorts first by host
                        //name; the server being talked to is the one choice
                        //that is always still there.
                        var fallback = hasOption(select, "cluster") ? "cluster" : info.dnsServerDomain;

                        if (hasOption(select, fallback))
                            select.val(fallback);

                        if (this.id === "optZonesClusterNode")
                            zonesNodeGone = wanted;
                    });

                    //the editor's selector mirrors the list's, which is the one
                    //every zone operation reads
                    if (nodeSwitch == null)
                        $("#optEditZoneClusterNode").val($("#optZonesClusterNode").val());
                }

                updateZoneNodeBanner();

                //Whatever Zones is showing came from a node that is no longer
                //there, and the selector now names another. Neither the rows
                //nor an open zone can be left up to be acted on - including
                //while another tab is on screen, which is where the node is
                //removed from, so this goes by display rather than :visible.
                if ((zonesNodeGone != null) && (($("#divEditZone").css("display") !== "none") || ($("#divViewZones").css("display") !== "none")) && (typeof refreshZones === "function")) {
                    refreshZones();
                    showAlert("warning", "Node Removed!", "The node " + zonesNodeGone + " is no longer part of the cluster. Showing the zones on " + $("#optZonesClusterNode").val() + ".");
                }
            }
            catch (e) {
                //the rebuild itself has already happened
            }

            return result;
        };
    }

    //The editor's node selector ships disabled: upstream only uses it to show
    //which node the zone was opened on. Every zone operation reads the zone
    //list's selector instead, so getting from a read-only copy to the node
    //where the zone can be edited meant Back, change the node on the list,
    //reopen the zone, and find the record again.
    //
    //Enabled here and made to do the obvious thing. The list's selector is set
    //with .val() only - firing its change event would run refreshZones(), which
    //flips the view to the list and races the editor.
    function initEditorNodeSwitch() {
        var select = $("#optEditZoneClusterNode");

        if (select.length === 0)
            return;

        select.prop("disabled", false);

        select.on("change", function () {
            switchEditorNode(select.val());
        });

        $(document).on("click", ".zone-node-switch", function (e) {
            e.preventDefault();
            switchEditorNode($(this).attr("data-node"));
        });

        //The two selectors are kept saying the same thing whenever the list's
        //is changed from outside a zone load, so that the one moment they do
        //differ means something: see commitRenderedNode().
        $("#optZonesClusterNode").on("change", function () {
            if (nodeSwitch == null)
                select.val($(this).val());
        });

        //The zone list can come back without having been reloaded - a zone
        //failed to open, or the list's own reload failed - and then its rows
        //belong to another node than the selector names. Every row action
        //reads the selector, so the selector is put back on the rows' node:
        //what is on screen is what gets acted on. Reloading instead would
        //loop for as long as the node that just failed stays down.
        var listPane = document.getElementById("divViewZones");

        if ((listPane != null) && (typeof MutationObserver !== "undefined")) {
            new MutationObserver(function () {
                var list = $("#optZonesClusterNode");

                if (!$("#divViewZones").is(":visible") || (clusterInfo() == null) || (listRowsNode == null) ||
                    (listRowsNode === list.val()) || !hasOption(list, listRowsNode))
                    return;

                list.val(listRowsNode);
                select.val(listRowsNode);

                if ((typeof Router !== "undefined") && (typeof Router.refresh === "function"))
                    Router.refresh();
            }).observe(listPane, { attributes: true, attributeFilter: ["style"] });
        }
    }

    //The node said it had the zone, and then the zone failed to load from it.
    //Upstream has put the zone list back up by now, under a selector naming
    //the new node; return to the copy that was working, and say why.
    function rollBackNodeSwitch(rollback) {
        //upstream has just said why; the reload below clears it
        var why = $(".AlertPlaceholder .alert").first().clone().children().remove().end().text().trim();

        $("#optZonesClusterNode").val(rollback.node);
        $("#optEditZoneClusterNode").val(rollback.node);

        showEditZone(rollback.zone, rollback.page, rollback.filterName, rollback.filterType);

        showAlert("warning", "Not On That Node!", "Could not open '" + rollback.zone + "' on " + rollback.failed +
            (why === "" ? "" : " (" + why + ")") + ". Back on " + rollback.node + ".");
    }

    //Upstream never cancels a request, so a zone asked for on one node can
    //arrive after the user has moved on to another, and it is drawn all the
    //same. What it does do is stamp the editor's selector with the node the
    //response came from, just before drawing. Every zone operation reads the
    //list's selector, so that one is brought into line here, before the draw:
    //what is on screen and what Add, Edit and Delete act on are then the same
    //node, whichever response won.
    function commitRenderedNode() {
        if ((nodeSwitch != null) || (clusterInfo() == null))
            return;

        var rendered = $("#optEditZoneClusterNode").val();
        var list = $("#optZonesClusterNode");

        if ((rendered != null) && (rendered !== "") && (rendered !== list.val()) && hasOption(list, rendered))
            list.val(rendered);
    }


    //The user went somewhere else while a switch was still asking. Its answer
    //is ignored from here on - finish() no longer recognises it - and the
    //selector is given back straight away rather than when a slow node replies.
    function cancelNodeSwitch() {
        if (nodeSwitch == null)
            return;

        nodeSwitch = null;
        $("#optEditZoneClusterNode").prop("disabled", false).val($("#optZonesClusterNode").val());
    }

    function switchEditorNode(node) {
        var editor = $("#optEditZoneClusterNode");
        var list = $("#optZonesClusterNode");
        var previous = list.val();
        var zone = $("#titleEditZone").attr("data-zone");

        if ((clusterInfo() == null) || (nodeSwitch != null) || (node == null) || (node === "") || (node === previous) ||
            (zone == null) || (zone === "") || !$("#divEditZone").is(":visible") || !hasOption(list, node)) {
            if (nodeSwitch == null)
                editor.val(previous);

            return;
        }

        var request = {
            zone: zone,
            node: node,
            page: Number($("#txtEditZonePageNumber").val()) || 1,
            filterName: $("#txtEditZoneFilterName").val(),
            filterType: $("#txtEditZoneFilterType").val(),
            y: window.pageYOffset || 0
        };

        nodeSwitch = request;
        editor.val(node).prop("disabled", true);

        function finish() {
            if (nodeSwitch !== request)
                return false;

            nodeSwitch = null;
            editor.prop("disabled", false);
            return true;
        }

        function stay(message) {
            if (!finish())
                return;

            editor.val(list.val());

            if (message != null)
                showAlert("warning", "Not On That Node!", message);
        }

        //Asked first, rather than just reopening the zone over there: when the
        //other node does not have the zone, upstream's error path drops back to
        //a zone list still holding the previous node's rows, and when it has a
        //parent of the zone the server quietly returns that instead. Without
        //listZone only the apex records come back, and it needs no more
        //permission than the editor itself does.
        HTTPRequest({
            url: "api/zones/records/get?domain=" + encodeURIComponent(zone) + "&zone=" + encodeURIComponent(zone) + "&node=" + encodeURIComponent(node),
            token: sessionData.token,
            success: function (responseJSON) {
                var found = null;

                if ((responseJSON != null) && (responseJSON.response != null) && (responseJSON.response.zone != null))
                    found = responseJSON.response.zone.name;

                //the user left the zone while this was in flight
                if (!$("#divEditZone").is(":visible") || ($("#titleEditZone").attr("data-zone") !== zone)) {
                    stay(null);
                    return;
                }

                //A dialog was opened while this was being asked. It was filled
                //from the node the editor is still showing - the zone file,
                //the zone's options - and would be saved to the other one.
                var dialogs = $(".modal").filter(function () {
                    var modal = $(this).data("bs.modal");
                    return (modal != null) && (modal.isShown === true);
                });

                if (dialogs.length > 0) {
                    stay(null);
                    return;
                }

                if ((found == null) || (normalizeZoneName(found) !== normalizeZoneName(zone))) {
                    stay("The zone '" + zone + "' does not exist on " + node + ". Still showing it on " + list.val() + ".");
                    return;
                }

                if (!finish())
                    return;

                list.val(node);
                pendingScroll = { zone: zone, y: request.y };
                switchRollback = { zone: zone, node: previous, failed: node, page: request.page, filterName: request.filterName, filterType: request.filterType };

                showEditZone(zone, request.page, request.filterName, request.filterType);
            },
            error: function () {
                stay(null); //HTTPRequest has already shown why
            },
            invalidToken: function () {
                finish();
                showPageLogin();
            }
        });
    }

    function updateZoneNodeBanner() {
        var banner = $("#divZoneNodeBanner");

        if (banner.length === 0)
            return;

        var info = clusterInfo();
        var primary = primaryNodeName();
        var node = $("#optZonesClusterNode").val();
        var type = $("#titleEditZone").attr("data-zone-type");

        if ((info == null) || (primary == null) || (node == null) || (node === "") || (node === primary) || (READ_ONLY_ZONE_TYPES.indexOf(type) < 0)) {
            banner.hide().html("");
            return;
        }

        //a member of the cluster's own catalog is certain to be owned by the
        //primary node; any other secondary zone may simply have its primary
        //somewhere else entirely, so the wording stays short of promising
        var managed = (typeof editZoneInfo !== "undefined") && (editZoneInfo != null) && (info.clusterDomain != null) &&
            (normalizeZoneName(editZoneInfo.catalog) === normalizeZoneName("cluster-catalog." + info.clusterDomain));

        banner.html("<span class=\"glyphicon glyphicon-lock\" aria-hidden=\"true\"></span> " +
            (managed
                ? "This is a read-only copy on <b>" + htmlEncode(node) + "</b>. The zone is edited on the primary node."
                : "This zone is read-only on <b>" + htmlEncode(node) + "</b>.") +
            " <a href=\"#\" class=\"btn btn-default btn-xs zone-node-switch\" data-node=\"" + htmlEncode(primary) + "\">" +
            (managed ? "Edit on " : "Open on ") + htmlEncode(primary) + " (primary)</a>").show();
    }

    // ------------------------------------------------- zone editor position

    //Asked for a zone a node does not have, the server answers with the closest
    //enclosing zone instead - the root zone, on a server that has one - and
    //upstream shows it without a word.
    function isParentFallback(asked, shown) {
        if ((asked == null) || (shown == null))
            return false;

        asked = normalizeZoneName(asked);
        shown = normalizeZoneName(shown);

        if (asked === shown)
            return false;

        return (shown === ".") || asked.endsWith("." + shown);
    }

    function stashListPosition(zone) {
        listPosition = {
            zone: zone,
            node: $("#optZonesClusterNode").val(),
            y: window.pageYOffset || 0,
            filterName: $("#txtZonesFilterName").val(),
            filterType: $("#optZonesFilterType").val(),
            page: String($("#txtZonesPageNumber").val())
        };
    }

    //Coming back from a zone reloads the list behind a loader and then focuses
    //the filter box, which leaves the page scrolled to the top and the row that
    //was opened nowhere in sight. Put back only when the list that comes back
    //is the one that was left: same node, same filter, same page.
    function restoreListPosition() {
        var position = listPosition;

        if ((position == null) || !$("#divViewZones").is(":visible"))
            return;

        listPosition = null;

        if ((position.node !== $("#optZonesClusterNode").val()) || (position.filterName !== $("#txtZonesFilterName").val()) ||
            (position.filterType !== $("#optZonesFilterType").val()) || (position.page !== String($("#txtZonesPageNumber").val())))
            return;

        var row = $("#tableZonesBody input[data-zone]").filter(function () {
            return $(this).attr("data-zone") === position.zone;
        }).closest("tr");

        try {
            window.scrollTo(0, position.y);
        }
        catch (e) {
            //cosmetic
        }

        if (row.length > 0) {
            row.addClass("zone-row-returned");

            setTimeout(function () {
                row.removeClass("zone-row-returned");
            }, 2500);
        }
    }

    function initZoneEditorPosition() {
        var original = window.showEditZone;

        if (typeof original === "function") {
            //"The zone last asked for" says nothing about the answer being
            //drawn when two loads overlap, so the name travels with its own
            //request. So does the way back, for a load that was the second
            //half of a node switch and fails.
            var tracked = latestOnly(original, "zones", {
                before: function (zone) {
                    var rollback = switchRollback;

                    switchRollback = null;

                    return { asked: zone == null ? null : zone, rollback: rollback };
                },

                success: function (context) {
                    requestedZone = context.asked;
                },

                error: function (context) {
                    if (context.rollback != null)
                        rollBackNodeSwitch(context.rollback);
                }
            });

            window.showEditZone = function (zone) {
                var args = Array.prototype.slice.call(arguments);

                try {
                    //Upstream reloads the zone after Add Record with Overwrite,
                    //after showing or hiding DNSSEC records, and after a handful
                    //of zone level actions, each time without the filter and
                    //some without the page - so the record just worked on is
                    //gone from view. A reload of the zone already on screen
                    //that does not say otherwise keeps both.
                    if ((zone != null) && (args.length < 3) && $("#divEditZone").is(":visible") && (zone === $("#titleEditZone").attr("data-zone"))) {
                        if (args[1] == null)
                            args[1] = Number($("#txtEditZonePageNumber").val()) || 1;

                        args[2] = $("#txtEditZoneFilterName").val();
                        args[3] = $("#txtEditZoneFilterType").val();
                    }

                    //the editor's refresh icon passes the page box's text, and
                    //upstream builds its Next link as pageNumber + 1: "3" + 1
                    if ((typeof args[1] === "string") && /^\d+$/.test(args[1]))
                        args[1] = Number(args[1]);

                    if ((zone != null) && $("#divViewZones").is(":visible"))
                        stashListPosition(zone);

                    cancelNodeSwitch();
                }
                catch (e) {
                    //open the zone regardless
                }

                return tracked.apply(this, args);
            };
        }

        var body = document.getElementById("tableZonesBody");

        //the list is rendered and its filter focused in one synchronous
        //callback; observers run after it, so this lands after that focus
        if ((body != null) && (typeof MutationObserver !== "undefined"))
            new MutationObserver(restoreListPosition).observe(body, { childList: true });
    }

    //runs each time the editor's table is drawn; see the wrapper in init()
    function zoneEditorShown(zone) {
        var asked = requestedZone;
        var fallback = false;

        requestedZone = null;

        if (isParentFallback(asked, zone)) {
            fallback = true;

            var node = $("#optZonesClusterNode").val();

            showAlert("warning", "Zone Not Found!", "The zone '" + asked + "' does not exist on " + ((node == null) || (node === "") ? "this server" : node) +
                ". Showing its parent zone '" + (zone === "." ? "<root>" : zone) + "' instead.");
        }

        if (pendingScroll != null) {
            var scroll = pendingScroll;

            pendingScroll = null;

            if (scroll.zone === zone) {
                //the editor is only made visible after the table is drawn
                setTimeout(function () {
                    try {
                        window.scrollTo(0, scroll.y);
                    }
                    catch (e) {
                        //cosmetic
                    }
                }, 0);
            }
        }

        updateZoneNodeBanner();

        return fallback;
    }

    //The Add/Edit Record form reads the zone, and for an edit the row, from the
    //editor behind it at the moment Save is pressed. If the editor has moved on
    //in the meantime - browser Back, or a slow zone response landing late - the
    //form still names the zone it was opened for and the write goes to the
    //other one. Refuse rather than guess.
    function initRecordFormGuard() {
        function target() {
            return { zone: $("#titleEditZone").attr("data-zone"), node: $("#optZonesClusterNode").val() };
        }

        function remember(name) {
            var original = window[name];

            if (typeof original !== "function")
                return;

            window[name] = function () {
                recordFormTarget = target();
                return original.apply(this, arguments);
            };
        }

        function guard(name) {
            var original = window[name];

            if (typeof original !== "function")
                return;

            window[name] = function () {
                var now = target();

                if ((recordFormTarget != null) && ((recordFormTarget.zone !== now.zone) || (recordFormTarget.node !== now.node))) {
                    var changed = (recordFormTarget.zone !== now.zone)
                        ? "the zone '" + recordFormTarget.zone + "', but the editor behind it has since changed to '" + now.zone + "'"
                        : "the zone '" + recordFormTarget.zone + "' on " + recordFormTarget.node + ", but the editor behind it has since moved to " + now.node;

                    showAlert("danger", "Not Saved!", "This form was opened for " + changed +
                        ". Nothing was saved. Close this form and open it again from the zone and node you want to change.", $("#divAddEditRecordAlert"));
                    return false;
                }

                return original.apply(this, arguments);
            };
        }

        remember("showAddRecordModal");
        remember("showEditRecordModal");
        guard("addRecord");
        guard("updateRecord");
    }

    // ------------------------------------------------- dashboard drill-downs

    //Every caller of showQueryLogs() is on the dashboard: the stat tiles, the
    //top clients/domains menus and the Show More dialog. Upstream opens Query
    //Logs with whatever node that tab was last on (the tiles pass none at all)
    //and with no time range, so the list on arrival does not correspond to the
    //number that was clicked.
    function initDashboardDrillDown() {
        var original = window.showQueryLogs;

        if (typeof original !== "function")
            return;

        window.showQueryLogs = function (domain, clientIp, node, rcode, responseType) {
            var fromDashboard = false;
            var range = null;
            var start = null;
            var end = null;

            try {
                fromDashboard = $("#mainPanelTabPaneDashboard").hasClass("active");
                range = $("input[name=rdStatType]:checked").val();
                start = $("#dpCustomDayWiseStart").val();
                end = $("#dpCustomDayWiseEnd").val();

                var dashboardNode = $("#optDashboardClusterNode").val();

                if (fromDashboard && (node == null) && (dashboardNode != null) && (dashboardNode !== ""))
                    node = dashboardNode;
            }
            catch (e) {
                //fall through with what was passed in
            }

            var result = original.call(this, domain, clientIp, node, rcode, responseType);

            try {
                if (fromDashboard) {
                    //the original has just reset the form, and only runs the
                    //query once the list of log apps has loaded
                    applyDashboardRange(range, start, end);
                    showLogsNodeNotice(node === "cluster");

                    //with the range in it, so a reload or Forward that gets
                    //here before the query has run still knows what to ask
                    if ((typeof Router !== "undefined") && (typeof Router.recordQueryLogsForm === "function"))
                        Router.recordQueryLogsForm();
                }
            }
            catch (e) {
                //the drill-down itself has already happened
            }

            return result;
        };

        $(document).on("click", ".logs-node-link", function (e) {
            e.preventDefault();

            //the inline onchange reloads the tab for the new node, but only
            //runs the query again when a result is already on screen - not
            //when the first one is still on its way, which would then land
            //under a notice naming another node
            //see initLatestOnly()
            $("#optLogsClusterNode").val($(this).attr("data-node")).trigger("change");
        });

        $("#optLogsClusterNode").on("change", function () {
            if ($("#divLogsNodeNotice").is(":visible"))
                showLogsNodeNotice(true);
        });

        //the notice describes one arrival, not the tab
        $(document).on("shown.bs.tab", 'a[data-toggle="tab"]', function () {
            var id = $(this).parent("li").attr("id");

            if ((id != null) && (id.indexOf("mainPanelTabList") === 0))
                showLogsNodeNotice(false);
        });
    }

    function applyDashboardRange(range, start, end) {
        if ((typeof moment !== "function") || (range == null))
            return;

        var FORMAT = "YYYY-MM-DDTHH:mm"; //what a datetime-local input takes
        var from = null;
        var to = null;

        //The windows the server actually counted, which are whole UTC hours,
        //days or months rather than "the last N" up to this minute: last week
        //is the seven UTC days before today, and so on. Built in UTC and shown
        //in local time, which is what the query logs form works in.
        switch (range) {
            case "lastHour":
                to = moment.utc().startOf("minute");
                from = to.clone().subtract(60, "minutes");
                break;

            case "lastDay":
                from = moment.utc().subtract(24, "hours").startOf("hour");
                to = from.clone().add(24, "hours");
                break;

            case "lastWeek":
                to = moment.utc().startOf("day");
                from = to.clone().subtract(7, "days");
                break;

            case "lastMonth":
                to = moment.utc().startOf("day");
                from = to.clone().subtract(31, "days");
                break;

            case "lastYear":
                to = moment.utc().startOf("month");
                from = to.clone().subtract(12, "months");
                break;

            case "custom":
                if ((start == null) || (start === "") || (end == null) || (end === ""))
                    return;

                //the instants refreshDashboard() sends: a range of more than a
                //week is read as UTC, anything shorter as local time
                from = moment(start);
                to = moment(end);

                if ((to.diff(from, "days") + 1) > 7) {
                    from = moment.utc(start);
                    to = moment.utc(end);
                }

                from = from.utc();
                to = to.utc();

                //Over a week the server counts whole UTC days, the last one
                //included. Shorter ranges are passed on as they were typed:
                //the server rounds those to hour or minute buckets in ways
                //not worth mirroring here, and what the user asked for is the
                //honest thing to search.
                var days = Math.round(to.diff(from, "days", true));

                if ((days + 1) > 7) {
                    from = from.startOf("day");
                    to = from.clone().add(days + 1, "days");
                }

                break;

            default:
                return;
        }

        if ((from != null) && from.isValid())
            $("#txtQueryLogStart").val(from.local().format(FORMAT));

        if ((to != null) && to.isValid())
            $("#txtQueryLogEnd").val(to.local().format(FORMAT));
    }

    //The dashboard can add every node up; the query logs cannot, they are read
    //from one node at a time. Arriving from a cluster wide number, say which
    //node this is and make the others one click away.
    function showLogsNodeNotice(show) {
        var notice = $("#divLogsNodeNotice");

        if (notice.length === 0)
            return;

        var info = clusterInfo();
        var current = $("#optLogsClusterNode").val();

        if (!show || (info == null) || (current == null) || (current === "")) {
            notice.hide().html("");
            return;
        }

        var html = "The dashboard was showing the whole cluster, but query logs are kept per node. Showing <b>" + htmlEncode(current) + "</b>.";
        var links = "";

        for (var i = 0; i < info.clusterNodes.length; i++) {
            var name = info.clusterNodes[i].name;

            if (name === current)
                continue;

            links += " <a href=\"#\" class=\"btn btn-default btn-xs logs-node-link\" data-node=\"" + htmlEncode(name) + "\">" + htmlEncode(name) + "</a>";
        }

        if (links !== "")
            html += " Switch to:" + links;

        notice.html(html).show();
    }

    // ---------------------------------------------------- remembered sizes

    //Page sizes are already remembered in localStorage by zone.js and logs.js,
    //but changing one only stored the preference: the table kept showing the old
    //number of rows until the user also found and pressed Go. Re-run the query
    //instead, from page one because the old page number no longer means the same
    //thing at a different page size.
    function initRememberedSelects() {
        $("#optZonesPerPage").on("change", function () {
            if ($("#divViewZones").is(":visible"))
                refreshZones(false, 1);
        });

        $("#optEditZoneRecordsPerPage").on("change", function () {
            if ($("#divEditZone").is(":visible"))
                showEditZonePage(1);
        });

        $("#optQueryLogsEntriesPerPage").on("change", function () {
            if ($("#divQueryLogsTable").is(":visible"))
                queryLogs(1);
        });
    }

    // ------------------------------------------------ unsaved settings guard

    var settingsNode = null; //node the settings on screen were loaded from

    //true when there is nothing unsaved, or the user agreed to discard it
    function confirmDiscardSettings(question) {
        if (!settingsDirty)
            return true;

        if (!window.confirm("You have unsaved changes in Settings. " + (question == null ? "Discard them?" : question)))
            return false;

        settingsDirty = false;
        return true;
    }

    function initSettingsGuard() {
        //the node selector picks which settings to show, it is not one of them
        $("#mainPanelTabPaneSettings").on("input change", "input, select:not(.cluster-node-dropdown), textarea", function () {
            settingsDirty = true;
        });

        //Upstream signs the next user in without a reload. Edits left by the
        //session that ended are not theirs to be asked about, and must not
        //keep the next load of the settings from happening.
        function forgetSettingsEdits() {
            settingsDirty = false;
            settingsNode = null;
        }

        var originalShowPageLogin = window.showPageLogin;

        if (typeof originalShowPageLogin === "function") {
            window.showPageLogin = function () {
                forgetSettingsEdits();
                return originalShowPageLogin.apply(this, arguments);
            };
        }

        var originalShowPageMain = window.showPageMain;

        if (typeof originalShowPageMain === "function") {
            window.showPageMain = function () {
                forgetSettingsEdits();
                return originalShowPageMain.apply(this, arguments);
            };
        }

        //Upstream reloads the settings from two inline handlers that no tab
        //event announces: the Settings tab's onclick, which also fires while
        //the tab is already up, and the node selector's onchange.
        var originalRefreshDnsSettings = window.refreshDnsSettings;

        if (typeof originalRefreshDnsSettings === "function") {
            window.refreshDnsSettings = function () {
                if (!confirmDiscardSettings()) {
                    //the selector has already moved; the settings have not
                    if (settingsNode != null)
                        $("#optSettingsClusterNode").val(settingsNode);

                    return undefined;
                }

                return originalRefreshDnsSettings.apply(this, arguments);
            };
        }

        //a fresh load of the settings, including the reload that follows a
        //successful save, means there is nothing pending any more
        var originalLoadDnsSettings = window.loadDnsSettings;

        if (typeof originalLoadDnsSettings === "function") {
            window.loadDnsSettings = function () {
                var result = originalLoadDnsSettings.apply(this, arguments);
                settingsDirty = false;
                settingsNode = $("#optSettingsClusterNode").val();

                //Upstream points the selector at the node that answered, and
                //then switches sub tab for the cluster or node layout, both
                //without an event the router could hear. Deferred, because the
                //sub tab is moved after this function returns.
                setTimeout(function () {
                    if ((typeof Router !== "undefined") && (typeof Router.refresh === "function") && $("#mainPanelTabListSettings").hasClass("active"))
                        Router.refresh();
                }, 0);

                return result;
            };
        }

        $(document).on("show.bs.tab", 'a[data-toggle="tab"]', function (e) {
            if (!settingsDirty)
                return;

            if (!$("#mainPanelTabListSettings").hasClass("active"))
                return;

            var targetId = $(this).parent("li").attr("id");

            //moving between the settings sub tabs keeps the edits on screen
            if ((targetId == null) || (targetId.indexOf("mainPanelTabList") !== 0) || (targetId === "mainPanelTabListSettings"))
                return;

            if (!confirmDiscardSettings("Leave the tab and discard them?"))
                e.preventDefault();
        });

        $(window).on("beforeunload", function (e) {
            if (!settingsDirty)
                return undefined;

            //modern browsers show their own wording; the string is only needed
            //to opt in to the prompt
            e.preventDefault();
            e.originalEvent.returnValue = "You have unsaved changes in Settings.";
            return "You have unsaved changes in Settings.";
        });
    }

    // ------------------------------------------------------ copy view link

    // ------------------------------------------------- zones search fallback

    //when a zone name filter finds nothing, offer to look inside the zones
    //instead of leaving the user at an empty table
    function initZonesSearchHint() {
        $(document).on("click", "#lnkZonesSearchRecords", function (e) {
            e.preventDefault();

            if (typeof GlobalSearch !== "undefined")
                GlobalSearch.open($("#txtZonesFilterName").val().trim());
        });

        var originalRefreshZones = window.refreshZones;

        if (typeof originalRefreshZones !== "function")
            return;

        //the zone table is filled asynchronously, so check once the response
        //has had a chance to land
        window.refreshZones = function () {
            var result = originalRefreshZones.apply(this, arguments);

            setTimeout(updateZonesSearchHint, 400);

            return result;
        };
    }

    function updateZonesSearchHint() {
        var hint = $("#divZonesSearchHint");

        if (hint.length === 0)
            return;

        var filter = $("#txtZonesFilterName").val().trim();

        if ((filter === "") || ($("#tableZonesBody tr").length > 0)) {
            hint.hide();
            return;
        }

        hint.html("No zone name matched <b>" + htmlEncode(filter) + "</b>. <a href=\"#\" id=\"lnkZonesSearchRecords\">Search inside the zones for records matching it</a>.").show();
    }

    // ------------------------------------------------------------------ init

    function init() {
        injectMarkup();
        initClipboard();
        initDsClickToCopy();
        initRememberedSelects();
        initSettingsGuard();
        initZonesSearchHint();
        initZoneChips();
        initLatestOnly();
        initNodeSelectors();
        initEditorNodeSwitch();
        initZoneEditorPosition();
        initRecordFormGuard();
        initDashboardDrillDown();

        //showEditZonePage runs once the zone's records are in, so the zone name
        //it reads has already been normalised by the server
        var originalShowEditZonePage = window.showEditZonePage;

        if (typeof originalShowEditZonePage === "function") {
            window.showEditZonePage = function () {
                try {
                    commitRenderedNode(); //before the router, further in, reads the node
                }
                catch (e) {
                    //never let this break the zone view
                }

                var result = originalShowEditZonePage.apply(this, arguments);

                try {
                    var zone = $("#titleEditZone").attr("data-zone");

                    //a zone the user did not ask for is not one they use
                    if (!zoneEditorShown(zone))
                        rememberZone(zone);
                }
                catch (e) {
                    //never let this break the zone view
                }

                return result;
            };
        }

        //back on the zone list, so the visit is over and reopening the same
        //zone is a new one
        var originalRefreshZones = window.refreshZones;

        if (typeof originalRefreshZones === "function") {
            //shares a group with showEditZone(): the list and the editor are
            //two views of one pane, and the newer request is the one wanted
            var trackedRefreshZones = latestOnly(originalRefreshZones, "zones", {
                before: function () {
                    return { node: $("#optZonesClusterNode").val() };
                },

                success: function (context) {
                    listRowsNode = context.node; //the rows about to be drawn are this node's
                }
            });

            window.refreshZones = function (checkDisplay) {
                //Upstream returns without loading anything when asked this way
                //while the list is not up - the Zones tab's own onclick does,
                //even from inside the editor - so that is not the visit ending.
                if (!(checkDisplay && ($("#divViewZones").css("display") === "none"))) {
                    zoneInView = null;
                    pendingScroll = null;
                    requestedZone = null;
                    switchRollback = null;
                    cancelNodeSwitch();
                    renderZoneChips(); //drops the "you are here" marker
                }

                return trackedRefreshZones.apply(this, arguments);
            };
        }
    }

    return {
        init: init,
        copyText: copyText,
        openZone: openZone,

        //asked by the router before back/forward moves Settings to another node
        confirmDiscardSettings: function () {
            return confirmDiscardSettings();
        },

        //exposed for the regression tests and for anyone wanting to reset the row
        zoneUsage: function () {
            return rankZones(readZoneUsage());
        },

        forgetAllZones: function () {
            try {
                var key = zoneUsageKey();

                if (key != null)
                    localStorage.removeItem(key);

                localStorage.removeItem(ZONE_USAGE_KEY);
                localStorage.removeItem(RECENT_ZONES_KEY);
            }
            catch (e) {
                //optional
            }

            renderZoneChips();
        }
    };
})();

$(function () {
    UX.init();
});
