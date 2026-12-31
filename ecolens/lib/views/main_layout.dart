import 'package:ecolens/core/theme.dart';
import 'package:ecolens/services/places_service.dart';
import 'package:ecolens/viewmodels/navigation_viewmodel.dart';
import 'package:provider/provider.dart';
import 'package:ecolens/views/adaptive_map_screen.dart';
import 'package:ecolens/views/about.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import 'maplibre_web_bridge_stub.dart'
    if (dart.library.html) 'maplibre_web_bridge_web.dart' as web_bridge;
import 'package:ecolens/widgets/site_page_stub.dart'
    if (dart.library.html) 'package:ecolens/widgets/site_page_web.dart';

class MainLayout extends StatefulWidget {
  final int initialIndex;

  /// When set (deep link `/#/map?place=<id>`), the map flies to that
  /// documented place.
  final String? scopePlaceId;

  const MainLayout({super.key, this.initialIndex = 0, this.scopePlaceId});

  @override
  State<MainLayout> createState() => _MainLayoutState();
}

class _MainLayoutState extends State<MainLayout> {
  /// Community and News load when first opened, not while the map is starting.
  final Set<int> _opened = {};

  @override
  void initState() {
    super.initState();
    // Schedule the tab update after the build to prevent state errors
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (widget.initialIndex != 0) {
        Provider.of<NavigationViewModel>(
          context,
          listen: false,
        ).setIndex(widget.initialIndex);
      }
      _applyPlaceScope();
    });
  }

  /// Resolve a `?place=<id>` deep link against the Places spine and fly the
  /// map there.
  Future<void> _applyPlaceScope() async {
    final placeId = widget.scopePlaceId;
    if (placeId == null || placeId.isEmpty) return;
    final place = await PlacesService.byId(placeId);
    if (place == null || !mounted) return;
    context
        .read<NavigationViewModel>()
        .goToMapAt(place.lat, place.lon, label: place.name);
  }

  @override
  Widget build(BuildContext context) {
    final navVm = Provider.of<NavigationViewModel>(context);

    // On the Map tab the map's own masthead (ChromeShell in the embedded
    // MapLibre page) carries the brand, omnibox and actions — a second
    // AppBar above it would duplicate all three. Other tabs keep it.
    final bool onMapTab = navVm.selectedIndex == 0;
    _opened.add(navVm.selectedIndex);

    return Scaffold(
      backgroundColor: EcoPaper.paper,
      appBar: onMapTab
          ? null
          : AppBar(
              backgroundColor: EcoPaper.paperRaised,
              surfaceTintColor: Colors.transparent,
              foregroundColor: EcoPaper.ink,
              elevation: 0,
              scrolledUnderElevation: 0,
              centerTitle: true, // Force center alignment for Android/iOS
              shape: const Border(bottom: BorderSide(color: EcoPaper.rule)),
              title: Row(
                mainAxisSize: MainAxisSize.min, // Shrinks row to fit content only
                children: [
                  EcoPaper.wordmark(size: 21),
                  if (MediaQuery.sizeOf(context).width >= 420) ...[
                    const SizedBox(width: 12),
                    Container(
                      padding: const EdgeInsets.only(left: 12),
                      decoration: const BoxDecoration(
                        border: Border(
                          left: BorderSide(color: EcoPaper.rule),
                        ),
                      ),
                      child: Text(
                        "Environmental intelligence",
                        style: EcoPaper.body(
                          size: 12.5,
                          color: EcoPaper.inkSoft,
                        ).copyWith(fontWeight: FontWeight.w500),
                      ),
                    ),
                  ],
                ],
              ),
            ),
      drawer: _buildDrawer(context), // Pass context for navigation
      // The tabs are embedded pages that swallow taps: while the menu is open
      // they let them through, so tapping outside the menu closes it.
      onDrawerChanged: (open) {
        web_bridge.setWebMapInteractive(!open);
        setSitePagesInteractive(!open);
      },
      // The tabs stay mounted. Swapping the body widget tore down
      // MapLibreMapScreen on every tab change, which reloaded the map iframe
      // (slow) and raced any pending fly-to against a document still loading.
      // IndexedStack keeps the offstage tabs alive and paints only the
      // selected one; expand sizing hands each tab the full body, exactly
      // the constraints a lone body child received before.
      body: IndexedStack(
        index: navVm.selectedIndex,
        sizing: StackFit.expand,
        children: [
          const AdaptiveMapScreen(),
          if (_opened.contains(1))
            const SitePage(path: 'community', title: 'Community story maps')
          else
            const SizedBox(),
          if (_opened.contains(2))
            const SitePage(path: 'news', title: 'Disaster news')
          else
            const SizedBox(),
        ],
      ),
      bottomNavigationBar: Container(
        decoration: const BoxDecoration(
          color: EcoPaper.paperRaised,
          border: Border(top: BorderSide(color: EcoPaper.rule)),
        ),
        child: BottomNavigationBar(
          currentIndex: navVm.selectedIndex,
          onTap: (index) => navVm.setIndex(index),
          backgroundColor: Colors.transparent,
          selectedItemColor: EcoPaper.navy,
          unselectedItemColor: EcoPaper.inkFaint,
          selectedLabelStyle: GoogleFonts.plusJakartaSans(
              fontSize: 12, fontWeight: FontWeight.w700),
          unselectedLabelStyle: GoogleFonts.plusJakartaSans(
              fontSize: 12, fontWeight: FontWeight.w500),
          type: BottomNavigationBarType.fixed,
          elevation: 0,
          items: const [
            BottomNavigationBarItem(
              icon: Icon(Icons.map_outlined),
              label: 'Map',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.people_outlined),
              label: 'Community',
            ),
            BottomNavigationBarItem(
              icon: Icon(Icons.newspaper_outlined),
              label: 'News',
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildDrawer(BuildContext context) {
    return Drawer(
      backgroundColor: EcoPaper.paperRaised,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.zero,
        side: BorderSide(color: EcoPaper.rule),
      ),
      child: ListView(
        padding: EdgeInsets.zero,
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(20, 40, 8, 20),
            decoration: const BoxDecoration(
              color: EcoPaper.paperRaised,
              border: Border(bottom: BorderSide(color: EcoPaper.rule)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      EcoPaper.wordmark(size: 26),
                      const SizedBox(height: 6),
                      Text(
                        "Environmental intelligence",
                        style: EcoPaper.body(size: 13, color: EcoPaper.inkSoft)
                            .copyWith(fontWeight: FontWeight.w500),
                      ),
                    ],
                  ),
                ),
                IconButton(
                  tooltip: 'Close the menu',
                  icon: const Icon(Icons.close, color: EcoPaper.inkSoft),
                  onPressed: () => Navigator.pop(context),
                ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          _drawerItem(
            context,
            icon: Icons.info_outline,
            title: "About",
            onTap: () => Navigator.push(
              context,
              MaterialPageRoute(builder: (context) => const AboutScreen()),
            ),
          ),
        ],
      ),
    );
  }

  Widget _drawerItem(
    BuildContext context, {
    required IconData icon,
    required String title,
    String? subtitle,
    required VoidCallback onTap,
  }) {
    return ListTile(
      leading: Icon(icon, color: EcoPaper.inkSoft, size: 22),
      title: Text(
        title,
        style: GoogleFonts.plusJakartaSans(
          color: EcoPaper.ink,
          fontSize: 14,
          fontWeight: FontWeight.w600,
        ),
      ),
      subtitle: subtitle == null
          ? null
          : Text(
              subtitle,
              style: GoogleFonts.plusJakartaSans(color: EcoPaper.inkFaint, fontSize: 11),
            ),
      onTap: () {
        Navigator.pop(context); // Close drawer first
        onTap();
      },
    );
  }
}
