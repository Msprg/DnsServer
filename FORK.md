# Fork notes

This is a fork of [TechnitiumSoftware/DnsServer](https://github.com/TechnitiumSoftware/DnsServer)
that adds some web console UX work. It is meant to be kept in sync with upstream,
so everything here is structured to keep the diff against upstream as small and
as mechanical to re-apply as possible.

## What the fork adds

| Feature | Where |
|---|---|
| URL reflects the current view; refresh / bookmark / new tab restore it; browser back and forward work; the requested view survives an SSO login | `DnsServerCore/www/js/router.js` |
| Global search across every zone's records, by name, record data or comment | `DnsServerCore/www/js/search.js` + `DnsServerCore/WebServiceZonesApiSearch.cs` |
| Zone record search: fuzzy instead of exact, matching values and comments too, filtering the table as you type | `DnsServerCore/www/js/search.js` |
| Type anywhere to search &mdash; the zone's own filter while a zone is open, the header box otherwise | `DnsServerCore/www/js/search.js` |
| Copy to clipboard, a row of the signed in user's most used zones on both the zone list and the zone editor, unsaved settings guard, working page size selects | `DnsServerCore/www/js/ux.js` |
| Cluster: the zone editor's node selector switches node in place, keeping the zone, search, page and scroll position; a read-only copy says so and offers the primary node in one click; node selectors no longer move when another browser tab or a rebuild touches them | `DnsServerCore/www/js/ux.js` |
| Cluster: the node is part of the URL, so reload, bookmarks, shared links and back/forward reopen a view on the node it was on | `DnsServerCore/www/js/router.js` |
| Dashboard drill-downs open Query Logs on the dashboard's node and time range, and Back returns to the dashboard; the Dashboard tab refreshes when clicked | `DnsServerCore/www/js/ux.js`, `DnsServerCore/www/js/router.js` |
| Zone editor keeps its search and page across the reloads upstream does after Add Record with Overwrite and similar; the zone list scrolls back to the zone that was left; a global search result opens on exactly the record picked (`=name`); a record form cannot save into a zone other than the one it was opened for | `DnsServerCore/www/js/ux.js`, `DnsServerCore/www/js/search.js`, `DnsServerCore/www/js/router.js` |
| Styling for all of the above, including dark and amber themes, plus sticky table headers | `DnsServerCore/www/css/ux.css` |

## Design rule

**All fork logic lives in files that do not exist upstream.** Those files hook
into the console by wrapping existing global functions and by injecting their
own markup at `$(document).ready`, rather than by editing upstream code.

Anything that unavoidably touches an upstream file is marked with a `FORK`
comment. To see every one of them:

```bash
grep -rn FORK --include='*.cs' --include='*.js' --include='*.html' \
    DnsServerCore/ docker-compose.yml
```

## Files that exist only in the fork

Nothing upstream references these, so they never conflict.

```
FORK.md
.github/workflows/docker-publish.yml
DnsServerCore/WebServiceZonesApiSearch.cs
DnsServerCore/www/css/ux.css
DnsServerCore/www/js/router.js
DnsServerCore/www/js/search.js
DnsServerCore/www/js/ux.js
```

## Every change to an upstream file

Twenty hunks across ten files. This is the entire conflict surface, and it is
worth re-deriving rather than trusting after a merge:

```bash
git fetch upstream
git diff --stat upstream/master...HEAD -- . \
    ':!FORK.md' ':!tools' ':!.github' \
    ':!DnsServerCore/WebServiceZonesApiSearch.cs' \
    ':!DnsServerCore/www/js/router.js' ':!DnsServerCore/www/js/search.js' \
    ':!DnsServerCore/www/js/ux.js' ':!DnsServerCore/www/css/ux.css'
```

| File | Change |
|---|---|
| `DnsServerCore/www/index.html` | One `<link>` and three `<script>` tags in `<head>`, in two hunks. Nothing else — all fork markup is injected by `js/ux.js`. |
| `DnsServerCore/www/js/auth.js` | The boot handler's `replaceState` gains `+ window.location.search`, so the query string survives startup. |
| `DnsServerCore/www/js/main.js` | Two hunks in `showPageMain()`: guard the default `refreshZones(true)` so it does not race the routed view, and call `Router.start()` at the end. |
| `DnsServerCore/WebServiceZonesApi.cs` | The word `partial` on the `WebServiceZonesApi` class declaration. |
| `DnsServerCore/DnsWebService.cs` | One `MapGetAndPost` line registering `/api/zones/records/search`. |
| `APIDOCS.md` | A new "Search Records" section. Pure insertion. |
| `DnsServerCore/DnsServerCore.csproj` | Two `ItemGroup`s at the end of the file declaring the four fork assets. |
| `docker-compose.yml` | `image:` repointed at this fork's GHCR image. |
| `DnsServerCore/Dns/ZoneManagers/AuthZoneManager.cs` | Nine hunks for two zone transfer fixes (see below). Root zone A/AAAA sync: two helpers, `GetRootZoneDelegations()` and `IsRootZoneGlue()`, and their calls in the `//root zone case` branches of `SyncZoneTransferRecords()` and `SyncIncrementalZoneTransferRecords()`. Local child zones: one helper, `GetOrAddSubDomainZoneForZoneTransfer()`, replacing `GetOrAddSubDomainZone()` at its three calls in those two methods. All three helpers sit above `CondenseIncrementalZoneTransferRecords()`. |
| `.gitignore` | `/node_modules/` and `/package-lock.json`, for the regression tests' jsdom install. |

## Syncing with upstream

```bash
git fetch upstream
git merge upstream/master        # or: git rebase upstream/master
```

Conflicts should be rare and confined to the table above. After merging:

1. Run the grep above and confirm all sixteen `FORK` markers are still present and
   still make sense. (Sixteen markers, twenty hunks: `.gitignore` and `APIDOCS.md`
   carry additions rather than marked edits, and three of the `AuthZoneManager.cs`
   hunks are calls to `IsRootZoneGlue()`, found by searching for that name.)
2. Check the anchors the fork depends on still exist. `js/ux.js` injects its
   markup next to these element ids, and `css/ux.css` targets tables by id:

   ```
   lnkUpdateAvailable   optZonesClusterNode   optEditZoneClusterNode   tableZones
   lblCreateApiTokenOutputToken   btnDeleteCachedZone   btnDeleteLog
   preDnsClientFinalResponse   preCachedZoneViewerBody   preLogViewerBody
   tableDnssecViewDsBody   divDnssecViewDsAlert
   pageMain   divEditZone   titleEditZone
   txtEditZoneFilterName   txtEditZoneFilterType
   optDashboardClusterNode   optLogsClusterNode   frmQueryLogs
   tableZonesBody   divAddEditRecordAlert   modalAddEditRecord
   ```

   If an anchor is renamed upstream, that one feature silently stops appearing;
   nothing breaks. The check script below reports it.
3. Check the global functions the fork wraps still exist with the same
   signatures: `showEditZone`, `showEditZonePage`, `refreshZones`,
   `refreshCachedZonesList`, `refreshAllowedZonesList`, `refreshBlockedZonesList`,
   `resolveQuery`, `viewLog`, `queryLogs`, `showEditDhcpScope`,
   `refreshDhcpScopes`, `refreshDnsSettings`, `loadDnsSettings`, `showPageLogin`,
   `showPageMain`, `updateAllClusterNodeDropDowns`, `showQueryLogs`, `showAbout`,
   `showAddRecordModal`, `showEditRecordModal`, `addRecord`, `updateRecord`.
   The fork also calls `refreshDashboard` and relies on the inline `onchange`
   of `optLogsClusterNode`. The unsaved settings guard wraps
   `refreshDnsSettings()` so that it asks before discarding edits, which
   covers the two reloads no tab event announces: the Settings tab's inline
   `onclick` (it fires on the tab that is already up, too) and the inline
   `onchange` of `optSettingsClusterNode`.

   The cluster work depends on three more upstream facts: every zone operation
   reads its node from `optZonesClusterNode` (the editor's own selector is
   display only upstream); `api/zones/records/get` without `listZone` answers
   with the zone it resolved, which is the closest parent when the zone asked
   for does not exist; and every node selector carries the class
   `cluster-node-dropdown`.

   `js/search.js` also depends on two things inside upstream's
   `showEditZonePage()`: that it only evaluates the record filter when the global
   `editZoneFilteredRecords` is null, and that records carry `index` back into
   `editZoneRecords`. The fork's zone search fills that array in beforehand
   rather than reimplementing the paging. `tools/test-webapp.js` reproduces that
   contract, so if upstream changes it the tests fail rather than the console.

   Also check that `SsoLoginFinalizeAsync` in `WebServiceAuthApi.cs` still ends
   by setting a `token` cookie and redirecting to `/`. `js/router.js` treats
   that cookie as the signal that a page load is the tail of an SSO round trip.
   If upstream ever carries the return URL through the flow itself, the
   sessionStorage hand-off in `router.js` becomes redundant and should go.
4. If upstream adds a main tab or a sub-tab, add it to `MAIN_TABS` / `SUB_TABS`
   in `js/router.js` so it becomes routable. `tools/check-fork.py` lists any
   tab or sub-tab present in `index.html` that the router does not know.
5. If you add a new file under `www/`, declare it in `DnsServerCore.csproj`.
   That file lists every asset by hand instead of globbing, so an undeclared
   asset builds fine and then 404s at runtime. `tools/check-fork.py` checks
   this.
6. Bump `TECHNITIUM_LIBRARY_REF` in `.github/workflows/docker-publish.yml` to
   the TechnitiumLibrary commit the merged upstream was built with. CI builds
   against that pinned commit, not the library's `master`, so an image can be
   rebuilt exactly and nothing unreviewed slips in. Take the newest library
   commit made before upstream's newest commit (the two repositories are
   committed together on release day):

   ```bash
   git clone --filter=blob:none --no-checkout \
       https://github.com/TechnitiumSoftware/TechnitiumLibrary.git tl
   git -C tl log -1 --format='%H %cI %s' \
       --before="$(git log -1 --format=%cI upstream/master)" origin/master
   ```

   Sanity check the pick: around a release the library has an "assembly
   version updated for release" commit a little before DnsServer's own, and
   `git -C tl diff --stat <that commit> <your pick>` should show nothing but
   docs. Update the comment above the variable with the dates. A manual run
   of the workflow can still build against another ref through its
   `technitium_library_ref` input.

### Web console regression tests

`tools/test-webapp.js` loads the real `index.html`, the real jQuery/Bootstrap
and the fork's own scripts into jsdom and drives the same call sequences the
console does. It exists because the static checks cannot see a URL that is
written correctly and then overwritten a moment later by an async callback that
misreads the DOM - which is exactly how the zone parameters were once lost.

It also stages the SSO round trip by hand: one jsdom window for the login page,
a second one seeded with the first one's `sessionStorage` and a `token` cookie,
standing in for the browser's trip out to the identity provider and back.

The rest covers the two search mechanisms: the header box's keyboard handling,
where a wrong guard either silently swallows keystrokes or hijacks every field
on the page, and the zone filter, whose stub in the harness reproduces
upstream's `editZoneFilteredRecords` contract so the fork's fuzzy matching is
exercised against the real thing.

```bash
npm install --no-save jsdom@22
node tools/test-webapp.js
node tools/test-webapp-real.js   # the cluster node switch, through upstream's real scripts
```

Both this and the check below run in CI before the image is built, and the
zone transfer test (`tools/test-root-zone-sync.py`, see below) runs against a
single-arch test image before the multi-arch image is pushed.

### Automated post-merge check

`tools/check-fork.py` verifies items 1 to 5 without needing a browser or a
build, and also confirms every fork asset is declared in the csproj:

```bash
python3 tools/check-fork.py
```

## Upstream bugs this fork works around

### Root zone A/AAAA records never reach secondaries

Upstream's zone transfer code has a `//root zone case` branch that files every
A and AAAA record in a zone named `.` as glue. Glue is kept only where an NS
record points at it, so every other address record in a root zone is dropped
on the secondary, by AXFR, IXFR and Resync alike. That shortcut is right for a
copy of the IANA root zone, whose A/AAAA records all sit below a TLD
delegation. It is wrong for a custom root zone, such as a `.` Forwarder zone in
a cluster catalog that carries local overrides: the primary answers them and
the secondaries forward the query and get NXDOMAIN.

The fork's fix treats an A/AAAA in a root zone as glue only when it is at or
below a delegation (a non-apex NS record in the transfer, or for IXFR one that
already exists in the zone); otherwise it is an ordinary record. Other record
types and non-root zones are untouched.

After upgrading, run a Resync of the root zone on each secondary that already
holds it. Records dropped before the upgrade stay missing until then: later
changes arrive by IXFR, which carries only the change itself.

`tools/test-root-zone-sync.py <image>` checks it on a two-node Docker setup
(custom root Primary, `.` Forwarder through a Catalog, and a normal zone, over
AXFR, IXFR and Resync). CI runs it on every build, pull requests included,
against a linux/amd64 image loaded into the runner's docker, and pushes nothing
if a check fails. Upstream's build fails 7 of the 26 checks in those
sections, the fixed build passes all of them. When the fix went in, two more checks were run by
hand. The real IANA root zone was transferred into both builds with ZONEMD
validation on, and the resulting 27,939-record AXFR was byte-identical with
matching referrals. A secondary synced by upstream's build was also recreated
from the fixed image on the same config volume: it loaded fine, picked up new
records by IXFR, recovered the old ones on Resync, and kept them across a
restart.

Known limit: an A/AAAA added in the same IXFR that removes the delegation above
it is still filed as glue. A Resync of the zone corrects it.

If upstream fixes this, the merge conflicts on those hunks. Take upstream's
side, drop the two helpers, this section and the `EXPECTED_MARKERS` entry, and
rerun the test script against the merged image.

### A zone transfer fails when the secondary hosts a zone below it

A secondary can host a zone of its own below a zone it transfers. In a cluster
this happens when a node keeps a local reverse zone, such as
`70.23.172.in-addr.arpa`, while `.` comes from the cluster catalog. If the
transferred zone has a name inside that local zone, upstream's
`GetOrAddSubDomainZone()` throws `The domain name '...' does not belong to the
zone:`. One such name aborts the whole AXFR or IXFR, so the secondary keeps its
old copy and retries forever. Routine IXFRs only fail when they carry such a
name, so the fault can stay hidden until the next Resync.

The fork routes the three `GetOrAddSubDomainZone()` calls in
`SyncZoneTransferRecords()` and `SyncIncrementalZoneTransferRecords()` through
`GetOrAddSubDomainZoneForZoneTransfer()`. That helper calls upstream's method
unchanged, so every name upstream accepts is stored exactly as before,
including the parent side of a delegation to the local zone. Only when the
method throws and the name lies inside another zone on the same server, below
the transferred one, does the helper skip the name and log `DNS Server skipped
the name '...' in a zone transfer for zone '...'`. Any other error still
aborts the transfer.

Skipping changes nothing that is served, because the local zone answers for
those names anyway. The secondary's copy of the zone does lack them, though.
If the local zone is later deleted, run a Resync of the transferred zone to
fetch them. The same applies to servers that transfer the zone from this
secondary.

`tools/test-root-zone-sync.py` covers it with 14 checks in two sections: a
local reverse zone under a catalog `.` (IXFR adds and deletes, Resync, and a
restart that reloads the saved zone files), and a normal zone that delegates
to a zone the secondary hosts (AXFR and IXFR, with the parent-side NS kept).
Upstream's build fails 8 of them and the earlier fork build 7. With the fix the
script passes all 40 of its checks.

If upstream fixes this, take its side of the conflict, drop the helper, this
section and four of the seven `EXPECTED_MARKERS`.

### Web console

These two are corrected from fork-only files, so neither adds anything to merge.

| Bug | Worked around by |
|---|---|
| `main.css` puts `.AlertPlaceholder` at `z-index: 1000`, under Bootstrap's modal backdrop at 1040. Any alert raised while a modal is open is drawn behind it and never seen &mdash; including the error explaining why the thing you just did failed. | `.AlertPlaceholder { z-index: 1060 }` in `css/ux.css` |
| Restore Settings deletes config files off disk, behind a blue `btn-primary` that reads as the safe default. | `js/ux.js` restyles it `btn-danger`. The pre-ticked "Delete Existing Files" is left alone: it decides what a restore *means*, and that is upstream's call. |

### Upstream bugs deliberately left alone

Not worth the merge surface. Better reported upstream than carried here.

- **`serializeTableData()` return value unchecked** at `auth.js:2125-2126` and
  `zone.js:2622-2623`. It returns `false` when a field fails validation, and
  those four callers pass it straight to `encodeURIComponent`, sending the
  literal string `"false"` as the permission list. Every other caller guards it.
  Fixing it means editing two upstream files in functions the fork has no other
  reason to touch.
- **`sortTable()` in `common.js`** sorts only the rows currently rendered, so on
  a paged table it sorts one page and calls it sorted, and it compares with
  `innerText.toLowerCase()`, so serials and dates sort as text. Fixing it
  properly means sorting the underlying data and re-paging &mdash; a
  reimplementation that would drift from upstream silently.

## Known limitations

- On a cluster the URL carries the node (`&node=`), and a URL without one opens
  on whatever the tab's selector holds. An earlier version of the fork left the
  node out on purpose, as an addressing question; in practice that meant a
  reload or a shared link to an editable zone reopened it as a read-only copy.
- The read-only banner in the zone editor goes by zone type (`Secondary`,
  `SecondaryForwarder`, `SecondaryCatalog`) on a node that is not the primary.
  A secondary zone whose primary is outside the cluster gets the banner too,
  worded more cautiously; its "Open on primary" finds the same read-only zone,
  or reports that the zone is not on that node.
- Switching node in the zone editor asks the target node for the zone first.
  That is one extra request per switch.
- Upstream never cancels a request and draws every answer, so the slower of
  two overlapping loads used to win. `latestOnly()` in `js/ux.js` delivers only
  the newest answer for `showEditZone`/`refreshZones` (one group),
  `refreshDashboard`, `refreshDnsSettings`, `queryLogs` and
  `showEditDhcpScope`. It works by swapping the global `HTTPRequest` for a
  pass-through for the span of the wrapped call, which relies on upstream
  issuing the request synchronously from inside that call and passing an
  options object with a `success` callback. Other views still have the race.
- Dashboard drill-downs fill the query logs dates with the window the server
  counted (whole UTC hours, days or months). That mapping mirrors
  `StatsManager.cs` and `WebServiceDashboardApi.cs`; if upstream changes its
  buckets, `applyDashboardRange()` in `js/ux.js` needs to follow.
- A cold deep link to a Cache, Allowed or Blocked domain still races the
  default root load `showPageMain()` issues for those tabs. Guarding it means
  more hunks in `main.js`, as was done for Zones.
- The most used zones row is kept per user, in `localStorage` under
  `zoneUsage:<username>` (from `sessionData.username`), and is drawn once
  `showPageMain()` has run; signing out empties it. Before that it was one
  row per browser under the bare `zoneUsage` key. That key is handed whole to
  the first user who signs in after the upgrade, and then removed: there is no
  telling whose visits it held, a copy for everyone would keep the leak, and
  dropping it would empty the row for the usual case of one person on their
  own browser. The older `recentZones` list migrates the same way. A user
  renamed while signed in on this browser takes the row along to the new name
  (checked as upstream's User Details or My Profile modal closes);
  one renamed while not signed in here leaves it under the old name, for
  whoever holds that name next, since the session carries no stable user id.
- Signing out (anything that reaches `showPageLogin()`) empties the header
  search box, closes its results, forgets the cached answer and drops any
  search still pending or in flight, since upstream signs the next user in
  without a reload. A cached answer is also tied to its query and node, so
  focusing the box after a node change asks the server again. Search results
  never show, and the zone filter never matches on, a record field whose name
  contains `password` or `secret` (today that is the FWD record's
  `proxyPassword`, which upstream's table masks too). The server's record
  search does not match a FWD record's proxy password either, so a search for
  it does not confirm a guess.
- The view a user had open is kept across the login page, in memory and (for
  SSO, which loses the page) in `sessionStorage`, together with their
  `sessionData.username`. Only that user is returned to it; anyone else gets
  their default view. Signing out also takes the view out of the address bar.
  A session that times out leaves the URL alone, so reloading the login page
  then makes it an ordinary link, which opens for whoever signs in, as far as
  their permissions allow. Earlier entries in the browser's own history are
  not touched either.
- The header search drops a superseded search's answer but does not abort its
  request, so the server still runs that scan to the end (at most its 3 second
  budget). Upstream's `HTTPRequest()` does not hand back the request to abort,
  and its error handler would raise an alert for an aborted one. The server
  stops scanning only when the connection closes, such as on page close.
- The `Docker Publish` workflow is the build of record: there is no .NET SDK and
  no sibling `TechnitiumLibrary` checkout in this working copy, so nothing here
  compiles locally. Push, and let CI tell you.
