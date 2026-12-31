import 'dart:io';
import 'package:ecolens/core/theme.dart';
import 'package:ecolens/data/community_data.dart';
import 'package:ecolens/viewmodels/community_viewmodel.dart';
import 'package:ecolens/services/moderation_service.dart';
import 'package:ecolens/views/community_stories_landing.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:latlong2/latlong.dart';
import 'package:provider/provider.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:url_launcher/url_launcher.dart';

/// Widest the stories hub grows.
const double _hubMax = 880;

class CommunityScreen extends StatefulWidget {
  const CommunityScreen({super.key});

  @override
  State<CommunityScreen> createState() => _CommunityScreenState();
}

class _CommunityScreenState extends State<CommunityScreen> {
  List<ConservationStory> _stories = [];
  bool _loadingStories = false;

  @override
  void initState() {
    super.initState();
    _loadConservationStories();
  }

  Future<void> _loadConservationStories() async {
    setState(() => _loadingStories = true);

    try {
      QuerySnapshot snapshot = await FirebaseFirestore.instance
          .collection('conservation_stories')
          .orderBy('created_at', descending: true)
          .limit(20)
          .get();

      // Honest empty state — no fabricated stories.
      _stories = snapshot.docs
          .map(
            (doc) => ConservationStory.fromMap(
              doc.data() as Map<String, dynamic>,
              doc.id,
            ),
          )
          .toList();
    } catch (e) {
      debugPrint('Error loading stories: $e');
      // A failed read shows the empty state. It never falls back to
      // sample stories: those named people and figures that do not exist.
      _stories = [];
    }

    if (mounted) setState(() => _loadingStories = false);
  }

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        backgroundColor: EcoPaper.paper,
        body: LayoutBuilder(
          builder: (context, constraints) {
            final phone = constraints.maxWidth < 600;
            final pad = phone ? 16.0 : 32.0;
            final width =
                (constraints.maxWidth - 2 * pad).clamp(0.0, _hubMax);
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _frame(pad, _buildSectionHeader(phone)),
                _frame(pad, _buildTabBar()),
                Expanded(
                  child: TabBarView(
                    physics: const BouncingScrollPhysics(),
                    children: [
                      _buildCommunityStoriesTabV2(phone: phone, pad: pad),
                      _buildClimateEventsTab(
                          phone: phone, pad: pad, width: width),
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  /// Centres [child] in the hub column at full column width.
  Widget _frame(double pad, Widget child) => Padding(
        padding: EdgeInsets.symmetric(horizontal: pad),
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: _hubMax),
            child: SizedBox(width: double.infinity, child: child),
          ),
        ),
      );

  /// A white card that is one tap target.
  Widget _cardShell({
    required Widget child,
    VoidCallback? onTap,
    BoxDecoration? decoration,
  }) {
    return Container(
      decoration: decoration ?? EcoPaper.card,
      clipBehavior: Clip.antiAlias,
      child: Material(
        color: Colors.transparent,
        child: InkWell(onTap: onTap, child: child),
      ),
    );
  }

  Widget _iconTile(IconData icon, HazardTone tone, {double size = 44}) =>
      Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: tone.tint,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Icon(icon, color: tone.text, size: size * 0.5),
      );

  Widget _statusChip(String text) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(
          color: EcoPaper.track,
          borderRadius: BorderRadius.circular(999),
        ),
        child: Text(
          text,
          style: EcoPaper.sans(
            size: 12,
            weight: FontWeight.w700,
            color: EcoPaper.navy,
          ),
        ),
      );

  // ═══════════════════════════════════════════════════════════════
  // SECTION HEADER + TAB BAR
  // ═══════════════════════════════════════════════════════════════

  Widget _buildSectionHeader(bool phone) {
    return Padding(
      padding: EdgeInsets.only(top: phone ? 24 : 40, bottom: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Community stories',
              style: EcoPaper.title(size: phone ? 28 : 34)),
          const SizedBox(height: 8),
          Text(
            'Told by the people living through it.',
            style: EcoPaper.body(
              size: phone ? 15 : 16,
              color: EcoPaper.inkSoft,
            ),
          ),
        ],
      ),
    );
  }

  /// A segmented control: a track with the selected tab as a white pill.
  Widget _buildTabBar() {
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: EcoPaper.track,
          borderRadius: BorderRadius.circular(12),
        ),
        child: TabBar(
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          dividerColor: Colors.transparent,
          indicatorSize: TabBarIndicatorSize.tab,
          indicator: BoxDecoration(
            color: EcoPaper.paperRaised,
            borderRadius: BorderRadius.circular(9),
            boxShadow: const [
              BoxShadow(
                color: Color(0x1A1F5B34),
                blurRadius: 6,
                offset: Offset(0, 2),
              ),
            ],
          ),
          labelColor: EcoPaper.ink,
          unselectedLabelColor: EcoPaper.inkSoft,
          labelStyle: EcoPaper.sans(size: 14, weight: FontWeight.w700),
          unselectedLabelStyle:
              EcoPaper.sans(size: 14, weight: FontWeight.w600),
          labelPadding: const EdgeInsets.symmetric(horizontal: 18),
          padding: EdgeInsets.zero,
          overlayColor: WidgetStateProperty.all(Colors.transparent),
          splashFactory: NoSplash.splashFactory,
          tabs: const [
            Tab(height: 38, text: 'Community stories'),
            Tab(height: 38, text: 'Climate events'),
          ],
        ),
      ),
    );
  }

  // ═══════════════════════════════════════════════════════════════
  // CLIMATE EVENTS TAB
  // Evidence-driven, research-led stories built from secondary
  // sources (UNOSAT, peer-reviewed, government data). First entry:
  // Pakistan 2022 Floods.
  // ═══════════════════════════════════════════════════════════════

  Widget _buildClimateEventsTab({
    required bool phone,
    required double pad,
    required double width,
  }) {
    return ListView(
      key: const PageStorageKey<String>('community-climate-events'),
      padding: const EdgeInsets.fromLTRB(0, 28, 0, 64),
      physics: const BouncingScrollPhysics(),
      children: [
        _frame(pad,
            _buildSubsectionLabel('Featured', 'The latest climate-event brief')),
        const SizedBox(height: 14),
        _frame(pad, _buildPakistanFeaturedCard(phone: phone, width: width)),
        const SizedBox(height: 40),
        _frame(pad, _buildSubsectionLabel('All climate events', null)),
        const SizedBox(height: 14),
        _frame(
          pad,
          _buildClimateEventListRow(
            title: 'Pakistan 2022 Floods',
            dateLabel: 'Jun 2026 · Updated weekly',
            chapters: 19,
            storymapUrl: '/stories/pakistan-2022/',
            documentaryUrl: '/stories/pakistan-2022/documentary/',
            documentaryReady: false,
          ),
        ),
        const SizedBox(height: 12),
        _frame(pad, _buildComingSoonRow()),
      ],
    );
  }

  Widget _buildPakistanFeaturedCard({
    required bool phone,
    required double width,
  }) {
    final wide = width >= 760;
    final flood = EcoPaper.hazard('FL');

    final image = Stack(
      fit: StackFit.expand,
      children: [
        Container(color: EcoPaper.track),
        // The NASA Landsat 'during' frame from the storymap.
        Image.network(
          Uri.base
              .resolve('/stories/pakistan-2022/assets/hero_during.jpg')
              .toString(),
          fit: BoxFit.cover,
          errorBuilder: (_, __, ___) => Container(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [flood.text, EcoPaper.navy],
              ),
            ),
            child: const Center(
              child: Icon(Icons.flood, color: Colors.white, size: 44),
            ),
          ),
        ),
        Positioned(
          top: 14,
          left: 14,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.94),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(flood.icon, size: 14, color: flood.text),
                const SizedBox(width: 6),
                Text(
                  'Climate event',
                  style: EcoPaper.sans(
                    size: 12.5,
                    weight: FontWeight.w700,
                    color: flood.text,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );

    final body = Padding(
      padding: EdgeInsets.all(phone ? 20 : 28),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text('CLIMATE EVENT · UPDATED JUN 2026',
              style: EcoPaper.label(size: 12, color: EcoPaper.teal)),
          const SizedBox(height: 8),
          Text('Pakistan 2022 Floods',
              style: EcoPaper.title(size: phone ? 24 : 28)),
          const SizedBox(height: 6),
          Text(
            'One-third under water · 33 M affected · recovery unfinished',
            style: EcoPaper.sans(
              size: 14.5,
              weight: FontWeight.w600,
              color: EcoPaper.inkSoft,
              height: 1.45,
            ),
          ),
          const SizedBox(height: 14),
          Text(
            'In summer 2022, monsoon rains and accelerated glacial melt put a third of Pakistan beneath water. Four years on, only 800 climate-resilient homes have replaced the 2.1 million destroyed.',
            style: EcoPaper.body(size: 15, color: EcoPaper.inkSoft),
          ),
          const SizedBox(height: 16),
          const Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              _MetaChip(text: '19 chapters'),
              _MetaChip(text: '3D flood simulation'),
              _MetaChip(text: 'UNOSAT · WorldPop · IOM'),
            ],
          ),
          const SizedBox(height: 22),
          Row(
            children: [
              Expanded(
                child: _FormatButton(
                  icon: Icons.map_outlined,
                  label: 'Story map',
                  sublabel: 'Interactive',
                  primary: true,
                  onTap: () => _openStoryUrl('/stories/pakistan-2022/'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _FormatButton(
                  icon: Icons.play_circle_outline,
                  label: 'Documentary',
                  sublabel: 'Short film',
                  primary: false,
                  onTap: () => _openStoryUrl(
                    '/stories/pakistan-2022/documentary/',
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );

    if (wide) {
      final imageWidth = width * 0.42;
      return _cardShell(
        onTap: () => _openStoryUrl('/stories/pakistan-2022/'),
        child: Stack(
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                SizedBox(width: imageWidth, height: 380),
                Expanded(child: body),
              ],
            ),
            Positioned(
              left: 0,
              top: 0,
              bottom: 0,
              width: imageWidth,
              child: image,
            ),
          ],
        ),
      );
    }
    return _cardShell(
      onTap: () => _openStoryUrl('/stories/pakistan-2022/'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(height: phone ? 200 : 260, child: image),
          body,
        ],
      ),
    );
  }

  Widget _buildClimateEventListRow({
    required String title,
    required String dateLabel,
    required int chapters,
    required String storymapUrl,
    required String documentaryUrl,
    required bool documentaryReady,
  }) {
    return _cardShell(
      decoration: EcoPaper.flat,
      onTap: () => _openStoryUrl(storymapUrl),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 12, 16),
        child: Row(
          children: [
            _iconTile(Icons.flood, EcoPaper.hazard('FL')),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: EcoPaper.headline(size: 16.5)),
                  const SizedBox(height: 3),
                  Text(
                    '$dateLabel · $chapters chapters',
                    style: EcoPaper.caption(size: 13),
                  ),
                ],
              ),
            ),
            const Icon(Icons.chevron_right, color: EcoPaper.inkFaint, size: 22),
          ],
        ),
      ),
    );
  }

  Widget _buildComingSoonRow() {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      decoration: BoxDecoration(
        color: EcoPaper.track,
        borderRadius: BorderRadius.circular(EcoPaper.radius),
      ),
      child: Row(
        children: [
          const Icon(Icons.more_horiz, color: EcoPaper.inkSoft, size: 20),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              'More climate events coming as EcoLens partners with research and journalism teams.',
              style: EcoPaper.body(size: 14, color: EcoPaper.inkSoft),
            ),
          ),
        ],
      ),
    );
  }

  // ═══════════════════════════════════════════════════════════════
  // COMMUNITY STORIES TAB (V2)
  // Primary-source, partnership-led stories. First slot reserved
  // for Homegrown Pigeon (New Westminster buried streams).
  // Existing Firestore conservation_stories shown below as
  // "Community submissions" so legacy content isn't lost.
  // ═══════════════════════════════════════════════════════════════

  Widget _buildCommunityStoriesTabV2({
    required bool phone,
    required double pad,
  }) {
    return ListView(
      key: const PageStorageKey<String>('community-stories'),
      padding: const EdgeInsets.fromLTRB(0, 28, 0, 64),
      physics: const BouncingScrollPhysics(),
      children: [
        // Explore a place through the people who live and work there: a
        // full-bleed landscape and a guided journey, not a grid of cards.
        _frame(pad, StoriesLanding.hero(context, phone: phone)),
        const SizedBox(height: 40),
        _frame(pad, _buildSubsectionLabel('What a story can do', 'Four purposes; every photograph only with consent')),
        const SizedBox(height: 14),
        _frame(pad, StoriesLanding.purposes(phone: phone)),
        const SizedBox(height: 40),
        _frame(pad, _buildSubsectionLabel('Published', 'Local investigations')),
        const SizedBox(height: 14),
        _frame(pad, _buildLeadInvestigationCard(phone: phone)),
        const SizedBox(height: 40),
        _frame(
          pad,
          _buildSubsectionLabel(
              'In the works', 'In development with a community partner'),
        ),
        const SizedBox(height: 14),
        _frame(pad, _buildPartnershipPlaceholderCard()),
        const SizedBox(height: 40),
        _frame(pad, StoriesLanding.onTheMap(context, openStory: _openStoryUrl)),
        const SizedBox(height: 16),
        _frame(pad, StoriesLanding.howAStoryGetsHere()),
        const SizedBox(height: 40),
        _frame(pad, _buildSubsectionLabel('Community submissions', null)),
        const SizedBox(height: 14),
        if (_stories.isNotEmpty)
          for (final s in _stories)
            _frame(
              pad,
              Padding(
                padding: const EdgeInsets.only(bottom: 16),
                child: _buildStoryCard(s),
              ),
            )
        else if (!_loadingStories)
          _frame(
            pad,
            Container(
              padding: const EdgeInsets.all(20),
              decoration: EcoPaper.flat,
              child: Row(
                children: [
                  _iconTile(Icons.forum_outlined, EcoPaper.hazard('other')),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Text(
                      'No community submissions yet.',
                      style: EcoPaper.body(size: 15, color: EcoPaper.inkSoft),
                    ),
                  ),
                ],
              ),
            ),
          )
        else
          const Center(
            child: Padding(
              padding: EdgeInsets.symmetric(vertical: 24),
              child: CircularProgressIndicator(color: EcoPaper.navy),
            ),
          ),
      ],
    );
  }

  /// The lead published investigation: a coloured header standing in for
  /// cover art until the story has its own photograph, then the headline,
  /// standfirst, meta line and one strong action.
  Widget _buildLeadInvestigationCard({required bool phone}) {
    final tone = EcoPaper.hazard('TC'); // teal, for rivers and streams
    return _cardShell(
      onTap: () => _openStoryUrl('/stories/daylighting-vancouver-2026/'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            height: phone ? 168 : 200,
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [tone.text, EcoPaper.navy],
              ),
            ),
            child: Stack(
              children: [
                Center(
                  child: Container(
                    width: 76,
                    height: 76,
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.14),
                      shape: BoxShape.circle,
                      border: Border.all(
                          color: Colors.white.withValues(alpha: 0.28)),
                    ),
                    child:
                        const Icon(Icons.water, color: Colors.white, size: 36),
                  ),
                ),
                Positioned(
                  left: 20,
                  bottom: 16,
                  child: Text(
                    'INVESTIGATION · VANCOUVER',
                    style: EcoPaper.label(
                      size: 12,
                      color: Colors.white.withValues(alpha: 0.85),
                    ),
                  ),
                ),
              ],
            ),
          ),
          Padding(
            padding: EdgeInsets.all(phone ? 20 : 28),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Coming Back — Daylighting Vancouver’s Buried Streams',
                  style: EcoPaper.title(size: phone ? 22 : 26)
                      .copyWith(height: 1.2),
                ),
                const SizedBox(height: 10),
                Text(
                  'The creeks that built this city still run beneath it — '
                  'piped, culverted, and forgotten. An eight-chapter '
                  'investigation into where they went, and what it would '
                  'take to bring them back to the surface.',
                  style: EcoPaper.deck(size: phone ? 15.5 : 16.5),
                ),
                const SizedBox(height: 20),
                Wrap(
                  spacing: 16,
                  runSpacing: 12,
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text('Jul 2026 · 8 chapters · Story map',
                        style: EcoPaper.caption(size: 13.5)),
                    FilledButton.icon(
                      onPressed: () => _openStoryUrl(
                          '/stories/daylighting-vancouver-2026/'),
                      style: FilledButton.styleFrom(
                        backgroundColor: EcoPaper.navy,
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(
                            horizontal: 18, vertical: 14),
                        shape: RoundedRectangleBorder(
                          borderRadius:
                              BorderRadius.circular(EcoPaper.buttonRadius),
                        ),
                      ),
                      icon: const Icon(Icons.arrow_forward, size: 18),
                      label: Text(
                        'Read the investigation',
                        style: EcoPaper.sans(
                          size: 14.5,
                          weight: FontWeight.w700,
                          color: Colors.white,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildPartnershipPlaceholderCard() {
    return Container(
      decoration: EcoPaper.flat,
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _iconTile(Icons.groups_outlined, EcoPaper.hazard('TC')),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Buried Streams of New Westminster',
                      style: EcoPaper.headline(size: 17),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'with Homegrown Pigeon Society',
                      style: EcoPaper.sans(
                        size: 13.5,
                        weight: FontWeight.w600,
                        color: EcoPaper.teal,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              _statusChip('In development'),
            ],
          ),
          const SizedBox(height: 14),
          Text(
            'Tracing the surface streams that ran through what is now '
            'New Westminster, what got piped underground over the last '
            'century, and the daylighting work that could bring some of '
            'them back. Built with Homegrown Pigeon Society as the first '
            'EcoLens community partnership.',
            style: EcoPaper.body(size: 15, color: EcoPaper.inkSoft),
          ),
        ],
      ),
    );
  }

  // ═══════════════════════════════════════════════════════════════
  // SHARED UTILITIES
  // ═══════════════════════════════════════════════════════════════

  Widget _buildSubsectionLabel(String label, String? sublabel) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: EcoPaper.heading(size: 20)),
        if (sublabel != null) ...[
          const SizedBox(height: 4),
          Text(
            sublabel,
            style: EcoPaper.body(size: 14.5, color: EcoPaper.inkSoft),
          ),
        ],
      ],
    );
  }

  Future<void> _openStoryUrl(String path) async {
    // Resolve the relative path against the current page URL so we get an
    // absolute URI. canLaunchUrl returns false for scheme-less paths, which
    // is why the button was silently failing before. On web we navigate in
    // the same tab; on mobile we open externally.
    final uri = Uri.base.resolve(path);
    try {
      await launchUrl(uri, webOnlyWindowName: '_self');
    } catch (e) {
      debugPrint('[CommunityScreen] launchUrl failed for $uri: $e');
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // COMMUNITY REPORTS TAB
  // ═══════════════════════════════════════════════════════════════

  Widget _buildCommunityReportsTab() {
    return Consumer<CommunityViewModel>(
      builder: (context, vm, child) {
        return CustomScrollView(
          physics: const BouncingScrollPhysics(),
          slivers: [
            _buildGuidelinesBanner(context),
            _buildStatsHeader(vm),
            SliverList(
              delegate: SliverChildBuilderDelegate(
                (context, index) =>
                    _buildReportCard(context, vm.reports[index], vm),
                childCount: vm.reports.length,
              ),
            ),
            const SliverPadding(padding: EdgeInsets.only(bottom: 80)),
          ],
        );
      },
    );
  }

  // ═══════════════════════════════════════════════════════════════
  // CONSERVATION STORIES TAB
  // ═══════════════════════════════════════════════════════════════

  Widget _buildConservationStoriesTab() {
    if (_loadingStories) {
      return const Center(
        child: CircularProgressIndicator(color: EcoPaper.navy),
      );
    }

    return RefreshIndicator(
      onRefresh: _loadConservationStories,
      color: EcoPaper.navy,
      child: CustomScrollView(
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(20, 20, 20, 0),
            sliver: SliverToBoxAdapter(
              child: Text(
                'CURATED CONSERVATION STORIES',
                style: EcoPaper.label(color: EcoPaper.inkFaint),
              ),
            ),
          ),
          SliverList(
            delegate: SliverChildBuilderDelegate(
              (context, index) => Padding(
                padding: const EdgeInsets.fromLTRB(20, 16, 20, 0),
                child: _buildStoryCard(_stories[index]),
              ),
              childCount: _stories.length,
            ),
          ),
          const SliverPadding(padding: EdgeInsets.only(bottom: 80)),
        ],
      ),
    );
  }

  /// A community submission from Firestore, as submitted.
  Widget _buildStoryCard(ConservationStory story) {
    final color = _getCategoryColor(story.category);
    return _cardShell(
      onTap: () => _showFullStory(story),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          AspectRatio(
            aspectRatio: 16 / 9,
            child: Stack(
              fit: StackFit.expand,
              children: [
                Container(color: EcoPaper.track),
                if (story.imageUrl.isNotEmpty)
                  Image.network(
                    story.imageUrl,
                    fit: BoxFit.cover,
                    errorBuilder: (context, error, stackTrace) => const Center(
                      child: Icon(Icons.image_not_supported_outlined,
                          color: EcoPaper.inkFaint),
                    ),
                  ),
                Positioned(
                  top: 12,
                  left: 12,
                  child: Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.94),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(_getCategoryIcon(story.category),
                            color: color, size: 14),
                        const SizedBox(width: 6),
                        Text(
                          _capitalise(story.category),
                          style: EcoPaper.sans(
                            size: 12.5,
                            weight: FontWeight.w700,
                            color: color,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (story.isVerified)
                  Positioned(
                    top: 12,
                    right: 12,
                    child: Container(
                      padding: const EdgeInsets.all(6),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.94),
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(Icons.verified,
                          color: EcoPaper.teal, size: 16),
                    ),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(Icons.location_on_outlined,
                        color: EcoPaper.inkFaint, size: 15),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(
                        story.location,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: EcoPaper.caption(size: 13),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Flexible(
                      child: Text(
                        story.author,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: EcoPaper.sans(
                          size: 13,
                          weight: FontWeight.w700,
                          color: EcoPaper.inkSoft,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Text(
                  story.title,
                  style: EcoPaper.headline(size: 18.5),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 6),
                Text(
                  story.summary,
                  style: EcoPaper.body(size: 14.5, color: EcoPaper.inkSoft),
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                ),
                if (story.metrics.isNotEmpty) ...[
                  const SizedBox(height: 14),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: story.metrics.entries.take(3).map((entry) {
                      return Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 6,
                        ),
                        decoration: BoxDecoration(
                          color: EcoPaper.paper,
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: EcoPaper.rule),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              _formatMetricValue(entry.key, entry.value),
                              style: EcoPaper.data(size: 13)
                                  .copyWith(fontWeight: FontWeight.w800),
                            ),
                            const SizedBox(width: 6),
                            Text(
                              _formatMetricLabel(entry.key),
                              style: EcoPaper.caption(size: 12.5),
                            ),
                          ],
                        ),
                      );
                    }).toList(),
                  ),
                ],
                const SizedBox(height: 16),
                Row(
                  children: [
                    Text('Read the full story', style: EcoPaper.link(size: 14.5)),
                    const SizedBox(width: 6),
                    const Icon(Icons.arrow_forward,
                        color: EcoPaper.teal, size: 16),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  void _showFullStory(ConservationStory story) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (context) => DraggableScrollableSheet(
        initialChildSize: 0.9,
        minChildSize: 0.5,
        maxChildSize: 0.95,
        builder: (context, scrollController) => Container(
          decoration: const BoxDecoration(
            color: EcoPaper.paperRaised,
            borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
          ),
          child: Column(
            children: [
              Container(
                margin: const EdgeInsets.symmetric(vertical: 12),
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: EcoPaper.rule,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              Expanded(
                child: SingleChildScrollView(
                  controller: scrollController,
                  padding: const EdgeInsets.fromLTRB(20, 8, 20, 40),
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 720),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (story.imageUrl.isNotEmpty) ...[
                            ClipRRect(
                              borderRadius:
                                  BorderRadius.circular(EcoPaper.radius),
                              child: AspectRatio(
                                aspectRatio: 16 / 9,
                                child: Image.network(
                                  story.imageUrl,
                                  fit: BoxFit.cover,
                                  errorBuilder: (_, __, ___) =>
                                      Container(color: EcoPaper.track),
                                ),
                              ),
                            ),
                            const SizedBox(height: 20),
                          ],
                          Text(story.title, style: EcoPaper.title(size: 28)),
                          const SizedBox(height: 12),
                          Wrap(
                            spacing: 12,
                            runSpacing: 6,
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (story.isVerified) ...[
                                    const Icon(Icons.verified,
                                        color: EcoPaper.teal, size: 16),
                                    const SizedBox(width: 4),
                                  ],
                                  Text(
                                    story.author,
                                    style: EcoPaper.sans(
                                      size: 14,
                                      weight: FontWeight.w700,
                                    ),
                                  ),
                                ],
                              ),
                              Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  const Icon(Icons.location_on_outlined,
                                      color: EcoPaper.inkFaint, size: 15),
                                  const SizedBox(width: 4),
                                  Text(story.location,
                                      style: EcoPaper.caption(size: 14)),
                                ],
                              ),
                            ],
                          ),
                          const SizedBox(height: 24),
                          Text(
                            story.fullContent,
                            style: EcoPaper.body(size: 17)
                                .copyWith(height: 1.65),
                          ),
                          if (story.metrics.isNotEmpty) ...[
                            const SizedBox(height: 28),
                            Text('IMPACT, AS SUBMITTED',
                                style: EcoPaper.label(size: 12)),
                            const SizedBox(height: 12),
                            Wrap(
                              spacing: 10,
                              runSpacing: 10,
                              children: story.metrics.entries.map((entry) {
                                return Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 14,
                                    vertical: 10,
                                  ),
                                  decoration: BoxDecoration(
                                    color: EcoPaper.paper,
                                    borderRadius: BorderRadius.circular(12),
                                    border: Border.all(color: EcoPaper.rule),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        _formatMetricValue(
                                            entry.key, entry.value),
                                        style: EcoPaper.data(size: 20)
                                            .copyWith(
                                                fontWeight: FontWeight.w800),
                                      ),
                                      Text(
                                        _formatMetricLabel(entry.key),
                                        style: EcoPaper.caption(size: 12.5),
                                      ),
                                    ],
                                  ),
                                );
                              }).toList(),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String _capitalise(String s) =>
      s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

  Color _getCategoryColor(String category) {
    switch (category) {
      case 'restoration':
        return EcoPaper.okGreen;
      case 'wildlife':
        return EcoPaper.amber;
      case 'community':
        return EcoPaper.teal;
      case 'research':
        return EcoPaper.navy;
      default:
        return EcoPaper.inkSoft;
    }
  }

  IconData _getCategoryIcon(String category) {
    switch (category) {
      case 'restoration':
        return Icons.forest;
      case 'wildlife':
        return Icons.pets;
      case 'community':
        return Icons.people;
      case 'research':
        return Icons.science;
      default:
        return Icons.auto_stories;
    }
  }

  String _formatMetricLabel(String key) {
    return key
        .replaceAll('_', ' ')
        .split(' ')
        .map(
          (word) =>
              word.isNotEmpty ? word[0].toUpperCase() + word.substring(1) : '',
        )
        .join(' ');
  }

  String _formatMetricValue(String key, dynamic value) {
    if (value is! num) return value.toString();
    if (key.contains('percent')) {
      return '$value%';
    } else if (key.contains('tonnes') || key.contains('carbon')) {
      return '${_formatNumber(value.round())}t';
    }
    return _formatNumber(value.round());
  }

  String _formatNumber(int number) {
    if (number >= 1000000) {
      return '${(number / 1000000).toStringAsFixed(1)}M';
    } else if (number >= 1000) {
      return '${(number / 1000).toStringAsFixed(1)}K';
    }
    return number.toString();
  }

  // ═══════════════════════════════════════════════════════════════
  // ORIGINAL COMMUNITY REPORTS WIDGETS (unchanged)
  // ═══════════════════════════════════════════════════════════════

  // --- 📋 GUIDELINES BANNER (Apple Requirement) ---
  Widget _buildGuidelinesBanner(BuildContext context) {
    return SliverToBoxAdapter(
      child: Container(
        margin: const EdgeInsets.fromLTRB(20, 16, 20, 0),
        padding: const EdgeInsets.all(16),
        decoration: EcoPaper.flat,
        child: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: EcoPaper.paperDeep,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: EcoPaper.rule),
              ),
              child: const Icon(
                Icons.verified_user,
                color: EcoPaper.survey,
                size: 20,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    "Community Guidelines",
                    style: GoogleFonts.plusJakartaSans(
                      color: EcoPaper.ink,
                      fontSize: 13,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    "Zero tolerance for abuse. Report issues to:",
                    style: GoogleFonts.plusJakartaSans(
                      color: EcoPaper.inkSoft,
                      fontSize: 11,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    "hello@rickyj.io",
                    style: GoogleFonts.plusJakartaSans(
                      color: EcoPaper.survey,
                      fontSize: 11,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ],
              ),
            ),
            IconButton(
              icon: const Icon(
                Icons.info_outline,
                color: EcoPaper.inkFaint,
                size: 20,
              ),
              onPressed: () => _showGuidelinesDialog(context),
            ),
          ],
        ),
      ),
    );
  }

  void _showGuidelinesDialog(BuildContext context) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: EcoPaper.paperRaised,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(10),
          side: const BorderSide(color: EcoPaper.rule),
        ),
        title: Row(
          children: [
            const Icon(Icons.verified_user, color: EcoPaper.survey),
            const SizedBox(width: 12),
            Text(
              "Community Guidelines",
              style: GoogleFonts.plusJakartaSans(
                color: EcoPaper.ink,
                fontWeight: FontWeight.w600,
                fontSize: 16,
              ),
            ),
          ],
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            _guidelineItem("🌍", "Purpose", "Environmental reporting & action"),
            const SizedBox(height: 12),
            _guidelineItem(
              "⛔",
              "Zero Tolerance",
              "No hate speech, harassment, or abuse",
            ),
            const SizedBox(height: 12),
            _guidelineItem(
              "🚫",
              "Prohibited",
              "No spam, explicit content, or false info",
            ),
            const SizedBox(height: 12),
            _guidelineItem(
              "🛡️",
              "Enforcement",
              "Violations = immediate removal",
            ),
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: EcoPaper.well,
              child: Row(
                children: const [
                  Icon(Icons.email, color: EcoPaper.survey, size: 18),
                  SizedBox(width: 8),
                  Text(
                    "hello@rickyj.io",
                    style: TextStyle(
                      color: EcoPaper.survey,
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text(
              "GOT IT",
              style: TextStyle(color: EcoPaper.survey),
            ),
          ),
        ],
      ),
    );
  }

  Widget _guidelineItem(String emoji, String title, String desc) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(emoji, style: const TextStyle(fontSize: 16)),
        const SizedBox(width: 8),
        Expanded(
          child: RichText(
            text: TextSpan(
              children: [
                TextSpan(
                  text: "$title: ",
                  style: const TextStyle(
                    color: EcoPaper.ink,
                    fontWeight: FontWeight.bold,
                    fontSize: 12,
                  ),
                ),
                TextSpan(
                  text: desc,
                  style: const TextStyle(
                    color: EcoPaper.inkSoft,
                    fontSize: 12,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  // --- 📊 STATS HEADER ---
  Widget _buildStatsHeader(CommunityViewModel vm) {
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 10),
        child: Container(
          padding: const EdgeInsets.all(20),
          decoration: EcoPaper.card,
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceAround,
            children: [
              _statItem(
                "TREES PLANTED",
                "${vm.totalTreesPlanted}",
                EcoPaper.okGreen,
                Icons.forest,
              ),
              _verticalDivider(),
              _statItem(
                "TOP REGION",
                vm.topPlantingRegion.toUpperCase(),
                EcoPaper.survey,
                Icons.public,
              ),
              _verticalDivider(),
              // 📂 ORG UPLOAD BUTTON
              GestureDetector(
                onTap: vm.isUploading
                    ? null
                    : () => vm.uploadOrganizationData(),
                child: Column(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(8),
                      decoration: BoxDecoration(
                        color: EcoPaper.paperDeep,
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: EcoPaper.rule),
                      ),
                      child: vm.isUploading
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: EcoPaper.survey,
                              ),
                            )
                          : const Icon(
                              Icons.cloud_upload,
                              color: EcoPaper.survey,
                              size: 20,
                            ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      "UPLOAD DATA",
                      style: EcoPaper.label(color: EcoPaper.inkSoft),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _statItem(String label, String value, Color color, IconData icon) {
    return Column(
      children: [
        Icon(icon, color: color, size: 24),
        const SizedBox(height: 8),
        Text(
          value,
          style: EcoPaper.data(size: 18),
        ),
        Text(
          label,
          style: EcoPaper.label(color: EcoPaper.inkFaint),
        ),
      ],
    );
  }

  Widget _verticalDivider() =>
      Container(height: 40, width: 1, color: EcoPaper.rule);

  // --- 📦 REPORT CARD (With Moderation Menu) ---
  Widget _buildReportCard(
    BuildContext context,
    CommunityReport report,
    CommunityViewModel vm,
  ) {
    final isPlanting = report.type == 'planting';
    final isPending = report.status == 'pending';
    // This app has no sign-in, so no post can be proven to belong to the
    // reader. Ownership stays false and the delete item is withheld; the
    // previous check compared against a shared literal, which offered Delete
    // on every in-app post to every user. Wire this to a real uid when
    // authentication lands.

    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
      decoration: BoxDecoration(
        color: EcoPaper.paperRaised,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(
          color: isPending ? EcoPaper.amber : EcoPaper.rule,
        ),
        boxShadow: const [
          BoxShadow(
            color: Color(0x1A1A2B1F),
            offset: Offset(3, 3),
            blurRadius: 0,
          ),
        ],
      ),
      child: Column(
        children: [
          _buildCardImage(report.imageUrl, report.tag, isPending),
          Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(
                      isPlanting ? Icons.park : Icons.warning_amber,
                      color: isPlanting ? EcoPaper.okGreen : EcoPaper.fire,
                      size: 16,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        report.userName,
                        style: const TextStyle(
                          color: EcoPaper.ink,
                          fontWeight: FontWeight.bold,
                          fontSize: 12,
                        ),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    // 3-DOT MENU (Report / Block / Delete)
                    PopupMenuButton<String>(
                      icon: const Icon(
                        Icons.more_vert,
                        color: EcoPaper.inkFaint,
                        size: 20,
                      ),
                      color: EcoPaper.paperRaised,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                        side: const BorderSide(color: EcoPaper.rule),
                      ),
                      onSelected: (value) =>
                          _handleMenuAction(context, value, report, vm),
                      itemBuilder: (ctx) => [
                        const PopupMenuItem(
                          value: 'report',
                          child: Row(
                            children: [
                              Icon(
                                Icons.flag_outlined,
                                color: EcoPaper.amber,
                                size: 18,
                              ),
                              SizedBox(width: 10),
                              Text(
                                "Report Post",
                                style: TextStyle(color: EcoPaper.ink),
                              ),
                            ],
                          ),
                        ),
                        const PopupMenuItem(
                          value: 'block',
                          child: Row(
                            children: [
                              Icon(
                                Icons.block,
                                color: EcoPaper.fire,
                                size: 18,
                              ),
                              SizedBox(width: 10),
                              Text(
                                "Block User",
                                style: TextStyle(color: EcoPaper.ink),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  report.locationName,
                  style: const TextStyle(
                    color: EcoPaper.inkFaint,
                    fontSize: 10,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  report.description,
                  style: const TextStyle(
                    color: EcoPaper.inkSoft,
                    fontSize: 13,
                    height: 1.4,
                  ),
                ),
                const SizedBox(height: 12),
                if (isPlanting)
                  Text(
                    "🌱 +${report.treeCount} Trees Added to Canopy",
                    style: const TextStyle(
                      color: EcoPaper.okGreen,
                      fontWeight: FontWeight.bold,
                      fontSize: 12,
                    ),
                  ),
                if (isPending)
                  const Text(
                    "⚠️ Pending Agent Verification",
                    style: TextStyle(
                      color: EcoPaper.amber,
                      fontStyle: FontStyle.italic,
                      fontSize: 11,
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  void _handleMenuAction(
    BuildContext context,
    String action,
    CommunityReport report,
    CommunityViewModel vm,
  ) {
    HapticFeedback.mediumImpact();

    switch (action) {
      case 'report':
        _showReportDialog(context, report, vm);
        break;
      case 'block':
        _showBlockConfirmation(context, report, vm);
        break;
      case 'delete':
        _showDeleteConfirmation(context, report, vm);
        break;
    }
  }

  void _showReportDialog(
    BuildContext context,
    CommunityReport report,
    CommunityViewModel vm,
  ) {
    String? selectedReason;

    showModalBottomSheet(
      context: context,
      backgroundColor: Colors.transparent,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setState) => Container(
          padding: const EdgeInsets.all(24),
          decoration: const BoxDecoration(
            color: EcoPaper.paper,
            border: Border(top: BorderSide(color: EcoPaper.rule)),
            borderRadius: BorderRadius.vertical(top: Radius.circular(3)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const Icon(Icons.flag, color: EcoPaper.amber),
                  const SizedBox(width: 12),
                  Text(
                    "Report Post",
                    style: GoogleFonts.plusJakartaSans(
                      color: EcoPaper.ink,
                      fontSize: 18,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Text(
                "Why are you reporting this post?",
                style: GoogleFonts.plusJakartaSans(
                  color: EcoPaper.inkSoft,
                  fontSize: 13,
                ),
              ),
              const SizedBox(height: 20),
              ...ModerationService.reportReasons.map(
                (reason) => GestureDetector(
                  onTap: () => setState(() => selectedReason = reason),
                  child: Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: selectedReason == reason
                          ? EcoPaper.paperDeep
                          : EcoPaper.paperRaised,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(
                        color: selectedReason == reason
                            ? EcoPaper.amber
                            : EcoPaper.rule,
                      ),
                    ),
                    child: Row(
                      children: [
                        Icon(
                          selectedReason == reason
                              ? Icons.radio_button_checked
                              : Icons.radio_button_off,
                          color: selectedReason == reason
                              ? EcoPaper.amber
                              : EcoPaper.inkFaint,
                          size: 20,
                        ),
                        const SizedBox(width: 12),
                        Text(
                          reason,
                          style: const TextStyle(
                            color: EcoPaper.ink,
                            fontSize: 14,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                height: 50,
                child: ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: EcoPaper.amber,
                    foregroundColor: EcoPaper.paperRaised,
                    elevation: 0,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                  onPressed: selectedReason == null
                      ? null
                      : () async {
                          await vm.reportPost(report.id, selectedReason!);
                          if (context.mounted) {
                            Navigator.pop(ctx);
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text("Report submitted. Thank you!"),
                                backgroundColor: EcoPaper.okGreen,
                              ),
                            );
                          }
                        },
                  child: const Text(
                    "SUBMIT REPORT",
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
              ),
              SizedBox(height: MediaQuery.of(context).padding.bottom + 16),
            ],
          ),
        ),
      ),
    );
  }

  void _showBlockConfirmation(
    BuildContext context,
    CommunityReport report,
    CommunityViewModel vm,
  ) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: EcoPaper.paperRaised,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(10),
          side: const BorderSide(color: EcoPaper.rule),
        ),
        title: const Row(
          children: [
            Icon(Icons.block, color: EcoPaper.fire),
            SizedBox(width: 12),
            Text("Block User", style: TextStyle(color: EcoPaper.ink)),
          ],
        ),
        content: Text(
          "Block ${report.userName}? You won't see their posts anymore.",
          style: const TextStyle(color: EcoPaper.inkSoft),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text(
              "CANCEL",
              style: TextStyle(color: EcoPaper.inkFaint),
            ),
          ),
          TextButton(
            onPressed: () async {
              await vm.blockUser(report.userId);
              if (context.mounted) {
                Navigator.pop(ctx);
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text("User blocked"),
                    backgroundColor: EcoPaper.fire,
                  ),
                );
              }
            },
            child: const Text(
              "BLOCK",
              style: TextStyle(color: EcoPaper.fire),
            ),
          ),
        ],
      ),
    );
  }

  void _showDeleteConfirmation(
    BuildContext context,
    CommunityReport report,
    CommunityViewModel vm,
  ) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: EcoPaper.paperRaised,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(10),
          side: const BorderSide(color: EcoPaper.rule),
        ),
        title: const Row(
          children: [
            Icon(Icons.delete, color: EcoPaper.fire),
            SizedBox(width: 12),
            Text("Delete Post", style: TextStyle(color: EcoPaper.ink)),
          ],
        ),
        content: const Text(
          "Delete this post? This action cannot be undone.",
          style: TextStyle(color: EcoPaper.inkSoft),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text(
              "CANCEL",
              style: TextStyle(color: EcoPaper.inkFaint),
            ),
          ),
          TextButton(
            onPressed: () async {
              await vm.deleteOwnPost(report.id);
              if (context.mounted) {
                Navigator.pop(ctx);
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text("Post deleted"),
                    backgroundColor: EcoPaper.fire,
                  ),
                );
              }
            },
            child: const Text(
              "DELETE",
              style: TextStyle(color: EcoPaper.fire),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCardImage(String imageUrl, String tag, bool isPending) {
    return Stack(
      children: [
        ClipRRect(
          borderRadius: const BorderRadius.vertical(top: Radius.circular(3)),
          child: AspectRatio(
            aspectRatio: 16 / 9,
            child: imageUrl.trim().isEmpty
                ? Container(
                    color: EcoPaper.paperDeep,
                    child: const Icon(
                      Icons.image_not_supported,
                      color: EcoPaper.inkFaint,
                      size: 40,
                    ),
                  )
                : Image.network(
                    imageUrl,
                    fit: BoxFit.cover,
                    errorBuilder: (context, error, stackTrace) {
                      return Container(
                        color: EcoPaper.paperDeep,
                        child: const Icon(
                          Icons.image_not_supported,
                          color: EcoPaper.inkFaint,
                          size: 40,
                        ),
                      );
                    },
                  ),
          ),
        ),
        if (isPending)
          Positioned(
            top: 10,
            right: 10,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: EcoPaper.amber,
                borderRadius: BorderRadius.circular(10),
              ),
              child: const Row(
                children: [
                  Icon(Icons.pending, color: EcoPaper.paperRaised, size: 12),
                  SizedBox(width: 4),
                  Text(
                    "PENDING",
                    style: TextStyle(
                      color: EcoPaper.paperRaised,
                      fontSize: 9,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  // --- 🛠️ SUBMISSION FLOW ---
  Widget _buildReportButton(BuildContext context) {
    return Consumer<CommunityViewModel>(
      builder: (context, vm, child) {
        return FloatingActionButton.extended(
          onPressed: () => _triggerSubmissionFlow(context, vm),
          backgroundColor: EcoPaper.survey,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(10),
          ),
          icon: const Icon(Icons.add, color: EcoPaper.paperRaised),
          label: Text(
            "NEW REPORT",
            style: GoogleFonts.plusJakartaSans(
              color: EcoPaper.paperRaised,
              fontWeight: FontWeight.bold,
              fontSize: 12,
              letterSpacing: 1,
            ),
          ),
        );
      },
    );
  }

  void _triggerSubmissionFlow(BuildContext context, CommunityViewModel vm) {
    String reportType = 'planting';
    final descController = TextEditingController();
    final treeController = TextEditingController();
    final locationController = TextEditingController();

    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => StatefulBuilder(
        builder: (context, setState) => Container(
          padding: EdgeInsets.fromLTRB(
            24,
            24,
            24,
            MediaQuery.of(ctx).viewInsets.bottom + 24,
          ),
          decoration: const BoxDecoration(
            color: EcoPaper.paper,
            border: Border(top: BorderSide(color: EcoPaper.rule)),
            borderRadius: BorderRadius.vertical(top: Radius.circular(3)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                "NEW REPORT",
                style: EcoPaper.label(size: 12, color: EcoPaper.ink),
              ),
              const SizedBox(height: 18),
              Row(
                children: [
                  Expanded(
                    child: _typeButton(
                      "PLANT TREES",
                      Icons.park,
                      reportType == 'planting',
                      () => setState(() => reportType = 'planting'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: _typeButton(
                      "REPORT LOSS",
                      Icons.warning,
                      reportType == 'alert',
                      () => setState(() => reportType = 'alert'),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 20),
              TextField(
                controller: locationController,
                style: const TextStyle(color: EcoPaper.ink),
                decoration: InputDecoration(
                  labelText: "Location",
                  labelStyle: const TextStyle(color: EcoPaper.inkSoft),
                  filled: true,
                  fillColor: EcoPaper.paperRaised,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: const BorderSide(color: EcoPaper.rule),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: descController,
                maxLines: 3,
                style: const TextStyle(color: EcoPaper.ink),
                decoration: InputDecoration(
                  labelText: "Description",
                  labelStyle: const TextStyle(color: EcoPaper.inkSoft),
                  filled: true,
                  fillColor: EcoPaper.paperRaised,
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10),
                    borderSide: const BorderSide(color: EcoPaper.rule),
                  ),
                ),
              ),
              if (reportType == 'planting') ...[
                const SizedBox(height: 12),
                TextField(
                  controller: treeController,
                  keyboardType: TextInputType.number,
                  style: const TextStyle(color: EcoPaper.ink),
                  decoration: InputDecoration(
                    labelText: "Number of Trees",
                    labelStyle: const TextStyle(color: EcoPaper.inkSoft),
                    filled: true,
                    fillColor: EcoPaper.paperRaised,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(10),
                      borderSide: const BorderSide(color: EcoPaper.rule),
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 20),
              SizedBox(
                width: double.infinity,
                height: 50,
                child: ElevatedButton(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: reportType == 'planting'
                        ? EcoPaper.survey
                        : EcoPaper.fire,
                    elevation: 0,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                  onPressed: vm.isUploading
                      ? null
                      : () async {
                          if (locationController.text.isEmpty) return;
                          final newReport = CommunityReport(
                            userName: "Community member",
                            // No sign-in, so no identity to record. The model
                            // default ('unknown') is used rather than a
                            // literal that pretends to name the reader.
                            locationName: locationController.text,
                            // No stand-in image. An empty url renders the
                            // neutral placeholder block instead of fetching a
                            // third-party host.
                            imageUrl: "",
                            description: descController.text,
                            tag: reportType == 'planting'
                                ? "Reforestation"
                                : "Deforestation",
                            verificationCount: 0,
                            mapLocation: const LatLng(-3.4653, -62.2159),
                            type: reportType,
                            treeCount: int.tryParse(treeController.text) ?? 0,
                            timestamp: DateTime.now(),
                          );
                          await vm.submitReport(newReport);
                          if (context.mounted) Navigator.pop(ctx);
                        },
                  child: vm.isUploading
                      ? const SizedBox(
                          height: 20,
                          width: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: EcoPaper.paperRaised,
                          ),
                        )
                      : Text(
                          reportType == 'planting'
                              ? "LOG PLANTING"
                              : "SUBMIT ALERT",
                          style: const TextStyle(
                            color: EcoPaper.paperRaised,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _typeButton(
    String label,
    IconData icon,
    bool isActive,
    VoidCallback onTap,
  ) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 14),
        decoration: BoxDecoration(
          color: isActive ? EcoPaper.paperDeep : EcoPaper.paperRaised,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(
            color: isActive ? EcoPaper.survey : EcoPaper.rule,
            width: isActive ? 2 : 1,
          ),
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(
              icon,
              color: isActive ? EcoPaper.survey : EcoPaper.inkFaint,
              size: 18,
            ),
            const SizedBox(width: 8),
            Text(
              label,
              style: TextStyle(
                color: isActive ? EcoPaper.survey : EcoPaper.inkFaint,
                fontWeight: FontWeight.bold,
                fontSize: 11,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Conservation Story Model
class ConservationStory {
  final String id;
  final String title;
  final String summary;
  final String fullContent;
  final String imageUrl;
  final String category;
  final String location;
  final String author;
  final bool isVerified;
  final DateTime createdAt;
  final Map<String, dynamic> metrics;

  ConservationStory({
    required this.id,
    required this.title,
    required this.summary,
    required this.fullContent,
    required this.imageUrl,
    required this.category,
    required this.location,
    required this.author,
    required this.isVerified,
    required this.createdAt,
    required this.metrics,
  });

  factory ConservationStory.fromMap(Map<String, dynamic> map, String docId) {
    return ConservationStory(
      id: docId,
      title: map['title'] ?? 'Untitled',
      summary: map['summary'] ?? '',
      fullContent: map['full_content'] ?? map['summary'] ?? '',
      imageUrl: map['image_url'] ?? '',
      category: map['category'] ?? 'general',
      location: map['location'] ?? 'Unknown',
      author: map['author'] ?? 'EcoLens Team',
      isVerified: map['is_verified'] ?? true,
      createdAt: (map['created_at'] as Timestamp?)?.toDate() ?? DateTime.now(),
      metrics: Map<String, dynamic>.from(map['metrics'] ?? {}),
    );
  }
}

// ═══════════════════════════════════════════════════════════════
// Climate-Event card helper widgets
// Small tag chip used in the Pakistan featured card and the
// dual-CTA button for picking between story-map / documentary.
// ═══════════════════════════════════════════════════════════════

class _MetaChip extends StatelessWidget {
  final String text;
  const _MetaChip({required this.text});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: EcoPaper.track,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        text,
        style: EcoPaper.sans(
          size: 12.5,
          weight: FontWeight.w600,
          color: EcoPaper.inkSoft,
        ),
      ),
    );
  }
}

class _FormatButton extends StatelessWidget {
  final IconData icon;
  final String label;
  final String sublabel;
  final bool primary;
  final VoidCallback onTap;

  const _FormatButton({
    required this.icon,
    required this.label,
    required this.sublabel,
    required this.primary,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final fg = primary ? Colors.white : EcoPaper.navy;
    return Material(
      color: primary ? EcoPaper.navy : EcoPaper.paperRaised,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(EcoPaper.buttonRadius),
        side: BorderSide(color: primary ? EcoPaper.navy : EcoPaper.rule),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Row(
            children: [
              Icon(icon, color: fg, size: 20),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: EcoPaper.sans(
                        size: 14,
                        weight: FontWeight.w700,
                        color: fg,
                      ),
                    ),
                    const SizedBox(height: 1),
                    Text(
                      sublabel,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: EcoPaper.sans(
                        size: 12,
                        weight: FontWeight.w500,
                        color: primary
                            ? Colors.white.withValues(alpha: 0.75)
                            : EcoPaper.inkFaint,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
