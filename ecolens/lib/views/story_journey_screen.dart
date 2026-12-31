import 'package:ecolens/core/theme.dart';
import 'package:ecolens/viewmodels/navigation_viewmodel.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

/// A community story as a guided journey through a real landscape.
///
/// Six chapters on the EcoEyes blueprint: who is doing the work, where it is
/// happening, the problem they face, what they are doing, what the evidence
/// shows (the organisation's own outputs kept apart from independently
/// measured outcomes) and what happens next. Communities appear with agency
/// and expertise, never as victims; names, faces and home locations only
/// with consent; the organisation reviews every chapter before it is
/// published. A story marked as a format example is exactly that: no partner
/// has agreed to it, so it carries no figures and no people.
class StoryBlueprint {
  final String id;
  final String title;
  final String place;
  final String region;
  final double lat;
  final double lng;

  /// A real satellite frame of the landscape, with its own provenance line.
  final String landscapeUrl;
  final String landscapeCredit;
  final bool formatExample;
  final String partner;
  final List<StoryChapter> chapters;

  const StoryBlueprint({
    required this.id,
    required this.title,
    required this.place,
    required this.region,
    required this.lat,
    required this.lng,
    required this.landscapeUrl,
    required this.landscapeCredit,
    required this.formatExample,
    required this.partner,
    required this.chapters,
  });
}

class StoryChapter {
  final String title;
  final String voice;
  final List<String> paragraphs;

  /// Chapter 5 only: what the organisation reports, and what was measured
  /// independently, never merged.
  final String? reportedOutputs;
  final String? observedOutcomes;
  final String? footnote;

  const StoryChapter({
    required this.title,
    required this.voice,
    required this.paragraphs,
    this.reportedOutputs,
    this.observedOutcomes,
    this.footnote,
  });
}

/// The format example from the design canvas. No partner, no figures, no
/// people: it shows the shape of a story on a real landscape (a Landsat 9
/// frame of the Godavari delta) until a community agrees to tell theirs.
const StoryBlueprint godavariFormatExample = StoryBlueprint(
  id: 'format-example-godavari',
  title: 'The people bringing a mangrove delta back to life',
  place: 'Godavari delta',
  region: 'Andhra Pradesh, India',
  lat: 16.80,
  lng: 82.30,
  landscapeUrl:
      'https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/82.0,16.7,82.5,17.1/1200x960.png?collection=landsat-c2-l2&item=LC09_L2SP_141048_20231224_02_T1&assets=red&assets=green&assets=blue&color_formula=gamma%20RGB%202.7%2C%20saturation%201.5%2C%20sigmoidal%20RGB%2015%200.55',
  landscapeCredit:
      'Landsat 9, 24 December 2023, true colour, 30 m · USGS via Microsoft Planetary Computer',
  formatExample: true,
  partner: 'No partner yet · format example',
  chapters: [
    StoryChapter(
      title: 'Who is doing the work',
      voice: 'The people themselves, in their own words and language',
      paragraphs: [
        'This chapter introduces the group: a village nursery collective, a fishers\' cooperative, a women\'s self-help group, a forest department crew. It says who they are the way they would say it, and what they know that no satellite does.',
        'In a published story this chapter is recorded with the people doing the work and reviewed by them. Here it is a placeholder: no one has agreed to be named.',
      ],
    ),
    StoryChapter(
      title: 'Where it is happening',
      voice: 'The landscape itself',
      paragraphs: [
        'The journey flies to the creeks, the planting blocks and the villages, on real satellite ground. The reader can pause anywhere and look around.',
        'Every place shown links to the same spot on the EcoEyes map, so a story and the live event record share one geography.',
      ],
    ),
    StoryChapter(
      title: 'The problem they face',
      voice: 'The people, with the record beside them',
      paragraphs: [
        'What the community says is wrong, in their framing: eroding banks, salt in the fields, a cyclone every few years, a creek that silted up. Disagreement about causes is kept, not smoothed over.',
        'Beside their account sit the observations EcoEyes can check: the 1989 to 2023 Landsat comparison, the storm tracks since 1980, the elevation screening.',
      ],
    ),
    StoryChapter(
      title: 'What they are doing',
      voice: 'Workers at the nursery and on the planting blocks',
      paragraphs: [
        'The method, as practised: which species, which blocks, which season, who decides. Expertise is shown as expertise.',
        'Where two people disagree about method, both are heard.',
      ],
    ),
    StoryChapter(
      title: 'What the evidence shows',
      voice: 'A nursery worker, in Telugu, with captions (placeholder)',
      paragraphs: [
        'Trees planted is an output. A healthier mangrove is an outcome. The story never lets the first stand in for the second.',
      ],
      reportedOutputs:
          'Seedlings raised and planted by block and year, from the organisation\'s own nursery ledger. Shown as their figure, with the ledger date. Numbers appear only from a partner\'s records.',
      observedOutcomes:
          'Canopy and extent change inside the planting block against an unplanted reference stand, from Sentinel-2 NDVI and Global Mangrove Watch, with dates, method and the datasets\' own accuracy. Shown only when measured; "not yet measurable" is a valid state for a young planting.',
      footnote:
          'Both measurements are run on the EcoEyes map (Explore, Measure the change) and link back here with their method attached.',
    ),
    StoryChapter(
      title: 'What happens next',
      voice: 'The group, on their own terms',
      paragraphs: [
        'What the group needs, what they plan, and how a reader can follow or help, with a link the group consented to. Nothing is asked for on their behalf.',
        'The story stays live: the next satellite pass, the next storm season and the next ledger entry update the evidence chapter.',
      ],
    ),
  ],
);

class StoryJourneyScreen extends StatefulWidget {
  final StoryBlueprint story;
  const StoryJourneyScreen({super.key, required this.story});

  @override
  State<StoryJourneyScreen> createState() => _StoryJourneyScreenState();
}

class _StoryJourneyScreenState extends State<StoryJourneyScreen> {
  int _chapter = 0;

  StoryBlueprint get s => widget.story;
  StoryChapter get c => s.chapters[_chapter];

  void _go(int i) {
    if (i < 0 || i >= s.chapters.length) return;
    setState(() => _chapter = i);
  }

  void _openOnMap() {
    context.read<NavigationViewModel>().goToMapAt(
          s.lat,
          s.lng,
          zoom: 10.5,
          label: s.place,
          extra: const {'explore': true},
        );
    Navigator.of(context).popUntil((r) => r.isFirst);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: EcoPaper.navy,
      body: LayoutBuilder(builder: (context, constraints) {
        final phone = constraints.maxWidth < 760;
        return Stack(
          fit: StackFit.expand,
          children: [
            // The landscape: a real satellite frame, credited.
            Image.network(
              s.landscapeUrl,
              fit: BoxFit.cover,
              alignment: const Alignment(0.3, 0.6),
              loadingBuilder: (ctx, child, progress) => progress == null
                  ? child
                  : const Center(
                      child: CircularProgressIndicator(color: Colors.white)),
              errorBuilder: (ctx, e, st) => Center(
                child: Text(
                  'The satellite frame could not be loaded.',
                  style: EcoPaper.body(size: 14, color: Colors.white70),
                ),
              ),
            ),
            DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.centerLeft,
                  end: Alignment.centerRight,
                  colors: [
                    EcoPaper.navy.withValues(alpha: 0.80),
                    EcoPaper.navy.withValues(alpha: 0.35),
                    EcoPaper.navy.withValues(alpha: 0.0),
                  ],
                  stops: const [0, 0.42, 0.65],
                ),
              ),
            ),
            SafeArea(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _topBar(phone),
                  Expanded(
                    child: phone
                        ? Column(
                            children: [
                              _chapterChips(),
                              const Spacer(),
                              Padding(
                                padding: const EdgeInsets.all(12),
                                child: _chapterCard(phone),
                              ),
                              _controls(phone),
                            ],
                          )
                        : Row(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              SizedBox(width: 270, child: _rail()),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Align(
                                      alignment: Alignment.topRight,
                                      child: Padding(
                                        padding: const EdgeInsets.only(
                                            right: 24, top: 8),
                                        child: _voicesNote(),
                                      ),
                                    ),
                                    const Spacer(),
                                    Row(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.end,
                                      children: [
                                        const SizedBox(width: 16),
                                        SizedBox(
                                            width: 520,
                                            child: _chapterCard(phone)),
                                        const Spacer(),
                                        _controls(phone),
                                        const SizedBox(width: 24),
                                      ],
                                    ),
                                    const SizedBox(height: 28),
                                  ],
                                ),
                              ),
                            ],
                          ),
                  ),
                ],
              ),
            ),
          ],
        );
      }),
    );
  }

  Widget _topBar(bool phone) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: Row(
        children: [
          TextButton(
            onPressed: () => Navigator.of(context).maybePop(),
            child: Text('‹ Stories',
                style: EcoPaper.sans(
                    size: 14, weight: FontWeight.w700, color: Colors.white)),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              '${s.title} · ${s.place} · ${s.partner}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: EcoPaper.sans(
                  size: 13, weight: FontWeight.w600, color: Colors.white),
            ),
          ),
          if (!phone) ...[
            _ghostButton('Open this place on the map', _openOnMap),
            const SizedBox(width: 8),
            _ghostButton('Captions · placeholder', null),
          ],
        ],
      ),
    );
  }

  Widget _ghostButton(String label, VoidCallback? onTap) {
    return OutlinedButton(
      onPressed: onTap,
      style: OutlinedButton.styleFrom(
        foregroundColor: Colors.white,
        side: BorderSide(color: Colors.white.withValues(alpha: 0.55)),
        shape: const StadiumBorder(),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      ),
      child: Text(label,
          style: EcoPaper.sans(
              size: 12.5, weight: FontWeight.w700, color: Colors.white)),
    );
  }

  Widget _rail() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(24, 16, 12, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('CHAPTERS',
              style: EcoPaper.label(
                  size: 11, color: Colors.white.withValues(alpha: 0.8))),
          const SizedBox(height: 8),
          for (var i = 0; i < s.chapters.length; i++)
            InkWell(
              onTap: () => _go(i),
              borderRadius: BorderRadius.circular(8),
              child: Container(
                height: 36,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                margin: const EdgeInsets.only(bottom: 4),
                decoration: BoxDecoration(
                  color: i == _chapter ? Colors.white : Colors.transparent,
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Row(
                  children: [
                    Container(
                      width: 20,
                      height: 20,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: i == _chapter ? EcoPaper.navy : Colors.transparent,
                        border: Border.all(
                            color: i == _chapter ? EcoPaper.navy : Colors.white,
                            width: 1.5),
                      ),
                      child: Text('${i + 1}',
                          style: EcoPaper.sans(
                              size: 11,
                              weight: FontWeight.w800,
                              color:
                                  i == _chapter ? Colors.white : Colors.white)),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        s.chapters[i].title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: EcoPaper.sans(
                            size: 13,
                            weight: i == _chapter
                                ? FontWeight.w800
                                : FontWeight.w600,
                            color: i == _chapter ? EcoPaper.navy : Colors.white),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 10),
          Text(
            'Each chapter flies the landscape to its place. Press Next, or pause anywhere and look around.',
            style: EcoPaper.body(
                size: 12, color: Colors.white.withValues(alpha: 0.8)),
          ),
        ],
      ),
    );
  }

  Widget _chapterChips() {
    return SizedBox(
      height: 44,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        itemCount: s.chapters.length,
        separatorBuilder: (_, __) => const SizedBox(width: 6),
        itemBuilder: (ctx, i) => ChoiceChip(
          label: Text('${i + 1} · ${s.chapters[i].title}'),
          selected: i == _chapter,
          onSelected: (_) => _go(i),
          selectedColor: Colors.white,
          backgroundColor: Colors.white.withValues(alpha: 0.15),
          labelStyle: EcoPaper.sans(
              size: 12,
              weight: FontWeight.w700,
              color: i == _chapter ? EcoPaper.navy : Colors.white),
          side: BorderSide(color: Colors.white.withValues(alpha: 0.4)),
        ),
      ),
    );
  }

  Widget _statusTag(String text, Color bg, Color fg) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(
            color: bg, borderRadius: BorderRadius.circular(4)),
        child: Text(text,
            style: EcoPaper.sans(size: 11, weight: FontWeight.w700, color: fg)),
      );

  Widget _evidenceBox(String tag, Color bg, Color fg, String lead, String body) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        border: Border.all(color: EcoPaper.rule),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _statusTag(tag, bg, fg),
          const SizedBox(height: 4),
          RichText(
            text: TextSpan(
              style: EcoPaper.body(size: 13.5, color: const Color(0xFF334155)),
              children: [
                TextSpan(
                    text: '$lead ',
                    style: EcoPaper.sans(
                        size: 13.5,
                        weight: FontWeight.w800,
                        color: EcoPaper.navy)),
                TextSpan(text: body),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _chapterCard(bool phone) {
    return Container(
      padding: const EdgeInsets.fromLTRB(22, 20, 22, 20),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.97),
        borderRadius: BorderRadius.circular(14),
        boxShadow: const [
          BoxShadow(
              color: Color(0x59000000), blurRadius: 30, offset: Offset(0, 8))
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Text('CHAPTER ${_chapter + 1} OF ${s.chapters.length}',
                  style: EcoPaper.label(size: 11, color: EcoPaper.inkSoft)),
              const Spacer(),
              Flexible(
                child: Text('Voice: ${c.voice}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: EcoPaper.caption(size: 12, color: EcoPaper.inkSoft)),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(c.title, style: EcoPaper.heading(size: 22)),
          const SizedBox(height: 8),
          for (final p in c.paragraphs)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(p,
                  style: EcoPaper.body(
                      size: 13.5, color: const Color(0xFF334155))),
            ),
          if (c.reportedOutputs != null) ...[
            _evidenceBox(
                'Reported · by the organisation',
                const Color(0xFFEEF3F8),
                EcoPaper.navy,
                'Activities and outputs.',
                c.reportedOutputs!),
            const SizedBox(height: 8),
            _evidenceBox('Observed · independent', const Color(0xFFE6F4EA),
                const Color(0xFF1E6B30), 'Outcomes.', c.observedOutcomes ?? ''),
            if (c.footnote != null) ...[
              const SizedBox(height: 8),
              Text(c.footnote!,
                  style: EcoPaper.caption(size: 12.5, color: EcoPaper.inkSoft)),
            ],
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton(
                  onPressed: _openOnMap,
                  style: OutlinedButton.styleFrom(
                    foregroundColor: EcoPaper.navy,
                    side: const BorderSide(color: EcoPaper.navy, width: 1.5),
                    shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(8)),
                  ),
                  child: Text('Open the comparison on the map',
                      style:
                          EcoPaper.sans(size: 13, weight: FontWeight.w700)),
                ),
              ],
            ),
          ],
          if (s.formatExample) ...[
            const SizedBox(height: 10),
            Text(
              'Format example: no partner has agreed to this story, so it carries no people, no figures and no photographs. The landscape is a real satellite frame: ${s.landscapeCredit}.',
              style: EcoPaper.caption(size: 12, color: EcoPaper.inkFaint),
            ),
          ],
        ],
      ),
    );
  }

  Widget _controls(bool phone) {
    final last = _chapter == s.chapters.length - 1;
    return Padding(
      padding: phone ? const EdgeInsets.fromLTRB(12, 0, 12, 12) : EdgeInsets.zero,
      child: Row(
        mainAxisAlignment: phone ? MainAxisAlignment.end : MainAxisAlignment.start,
        children: [
          _roundButton('‹', _chapter > 0 ? () => _go(_chapter - 1) : null),
          const SizedBox(width: 8),
          FilledButton(
            onPressed: last ? null : () => _go(_chapter + 1),
            style: FilledButton.styleFrom(
              backgroundColor: Colors.white,
              foregroundColor: EcoPaper.navy,
              shape: const StadiumBorder(),
              padding:
                  const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            ),
            child: Text(
              last ? 'End of the journey' : 'Next: ${s.chapters[_chapter + 1].title} ›',
              style: EcoPaper.sans(size: 14, weight: FontWeight.w800),
            ),
          ),
          if (phone) ...[
            const SizedBox(width: 8),
            _roundButton('⌖', _openOnMap),
          ],
        ],
      ),
    );
  }

  Widget _roundButton(String glyph, VoidCallback? onTap) {
    return SizedBox(
      width: 44,
      height: 44,
      child: OutlinedButton(
        onPressed: onTap,
        style: OutlinedButton.styleFrom(
          foregroundColor: Colors.white,
          backgroundColor: EcoPaper.navy.withValues(alpha: 0.6),
          side: BorderSide(color: Colors.white.withValues(alpha: 0.6)),
          shape: const CircleBorder(),
          padding: EdgeInsets.zero,
        ),
        child: Text(glyph, style: const TextStyle(fontSize: 18)),
      ),
    );
  }

  Widget _voicesNote() {
    return Container(
      width: 300,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: Colors.white.withValues(alpha: 0.95),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Voices in this story', style: EcoPaper.headline(size: 14)),
          const SizedBox(height: 4),
          Text(
            'People speak in their own language with captions. Where two people disagree about method, both are heard. Faces and home locations appear only with each person\'s consent; the organisation reviews every chapter.',
            style: EcoPaper.body(size: 12.5, color: const Color(0xFF334155)),
          ),
        ],
      ),
    );
  }
}
