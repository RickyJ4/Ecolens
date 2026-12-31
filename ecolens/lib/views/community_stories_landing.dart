import 'package:ecolens/core/theme.dart';
import 'package:ecolens/viewmodels/navigation_viewmodel.dart';
import 'package:ecolens/views/story_journey_screen.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

/// The Community stories landing: an editorial discovery page, not a card
/// grid. A place is explored through the people who live and work there.
/// Communities appear with agency, expertise, organising and disagreement,
/// never as victims. Nothing here is a partner story until a partner has
/// agreed: the featured journey is a format example and says so, the
/// photograph slots are consent placeholders, and the only story called
/// published is the one that exists.
class StoriesLanding {
  StoriesLanding._();

  /// Full-bleed landscape hero: the real Landsat frame of the Coringa creeks.
  static Widget hero(BuildContext context, {required bool phone}) {
    final s = godavariFormatExample;
    return ClipRRect(
      borderRadius: BorderRadius.circular(18),
      child: SizedBox(
        height: phone ? 380 : 440,
        child: Stack(
          fit: StackFit.expand,
          children: [
            Image.network(
              s.landscapeUrl,
              fit: BoxFit.cover,
              alignment: const Alignment(0.3, 0.7),
              errorBuilder: (ctx, e, st) => Container(color: EcoPaper.navy),
            ),
            DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    EcoPaper.navy.withValues(alpha: 0.10),
                    EcoPaper.navy.withValues(alpha: 0.85),
                  ],
                  stops: const [0.25, 1],
                ),
              ),
            ),
            Positioned(
              left: 16,
              top: 16,
              child: _tag('Format example · no partner yet · satellite view'),
            ),
            Positioned(
              left: phone ? 18 : 28,
              right: phone ? 18 : 28,
              bottom: phone ? 18 : 28,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('FEATURED JOURNEY · ${s.place.toUpperCase()}',
                      style: EcoPaper.label(size: 11, color: Colors.white.withValues(alpha: 0.85))),
                  const SizedBox(height: 6),
                  Text(s.title,
                      style: EcoPaper.title(size: phone ? 26 : 34, color: Colors.white)),
                  const SizedBox(height: 8),
                  Text(
                    'Six chapters through a real landscape: who is doing the work, where, the problem they face, what they are doing, what the evidence shows, and what happens next. Linked to the same place on the map and to the 1989 to 2023 comparison. Published only with written consent.',
                    style: EcoPaper.body(size: phone ? 13.5 : 15, color: Colors.white.withValues(alpha: 0.9)),
                  ),
                  const SizedBox(height: 14),
                  Wrap(
                    spacing: 10,
                    runSpacing: 10,
                    children: [
                      FilledButton(
                        onPressed: () => Navigator.of(context).push(
                          MaterialPageRoute(builder: (_) => StoryJourneyScreen(story: s)),
                        ),
                        style: FilledButton.styleFrom(
                          backgroundColor: Colors.white,
                          foregroundColor: EcoPaper.navy,
                          shape: const StadiumBorder(),
                          padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
                        ),
                        child: Text('Enter the story', style: EcoPaper.sans(size: 14, weight: FontWeight.w800)),
                      ),
                      OutlinedButton(
                        onPressed: () => context.read<NavigationViewModel>().goToMapAt(
                              s.lat,
                              s.lng,
                              zoom: 10.5,
                              label: s.place,
                              extra: const {'explore': true},
                            ),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white,
                          side: BorderSide(color: Colors.white.withValues(alpha: 0.6)),
                          shape: const StadiumBorder(),
                          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                        ),
                        child: Text('See how this delta changed', style: EcoPaper.sans(size: 14, weight: FontWeight.w700, color: Colors.white)),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Text(s.landscapeCredit,
                      style: EcoPaper.caption(size: 11.5, color: Colors.white.withValues(alpha: 0.7))),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// The four purposes a story can serve. Each image slot is a consent
  /// placeholder, never a borrowed photograph.
  static Widget purposes({required bool phone}) {
    const items = [
      ('Restoring ecosystems', 'Mangroves, streams, forests and wetlands brought back by the people who depend on them.', Icons.park_outlined, 'TC'),
      ('Living with hazards', 'Floods, storms, fire and drought, as the people who prepare for them see them.', Icons.waves_outlined, 'FL'),
      ('Local knowledge', 'What a place knows that no satellite does: seasons, soils, old channels, names.', Icons.menu_book_outlined, 'DR'),
      ('Building resilience', 'Organising, planning and the slow work that does not make the news.', Icons.groups_outlined, 'EQ'),
    ];
    Widget card((String, String, IconData, String) it) {
      final tone = EcoPaper.hazard(it.$4);
      return Container(
        decoration: EcoPaper.card,
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              height: 110,
              width: double.infinity,
              color: tone.tint,
              child: Stack(
                children: [
                  Center(child: Icon(it.$3, size: 34, color: tone.text)),
                  Positioned(left: 10, bottom: 8, child: _tag('Photograph: with consent only', dark: false)),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 12, 14, 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(it.$1, style: EcoPaper.headline(size: 15.5)),
                  const SizedBox(height: 4),
                  Text(it.$2, style: EcoPaper.body(size: 13, color: EcoPaper.inkSoft)),
                ],
              ),
            ),
          ],
        ),
      );
    }

    final cards = [for (final it in items) card(it)];
    if (phone) {
      return Column(children: [for (final c in cards) Padding(padding: const EdgeInsets.only(bottom: 12), child: c)]);
    }
    // A ListView gives no height; IntrinsicHeight lets the four cards share
    // the tallest one's height without an unbounded-constraint error.
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < cards.length; i++) ...[
            Expanded(child: cards[i]),
            if (i < cards.length - 1) const SizedBox(width: 12),
          ],
        ],
      ),
    );
  }

  /// Stories as places: solid pins are published, dashed ones are
  /// conversations under way, and nothing is said about those until the
  /// community agrees.
  static Widget onTheMap(BuildContext context, {required void Function(String url) openStory}) {
    final rows = [
      _StoryPin('Vancouver\'s buried streams', 'Vancouver, British Columbia · EcoLens investigation', 'Published', true, 49.279, -123.112, '/stories/daylighting-vancouver-2026/'),
      _StoryPin('Pakistan 2022 floods', 'Indus basin · climate-event brief from secondary sources', 'Published', true, 27.5, 68.5, '/stories/pakistan-2022/'),
      _StoryPin('Buried streams of New Westminster', 'with Homegrown Pigeon Society', 'In conversation', false, 49.207, -122.911, null),
      _StoryPin('BC\'s drying watersheds', 'British Columbia', 'Story coming soon', false, 50.5, -121.5, null),
    ];
    return Container(
      decoration: EcoPaper.card,
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('Stories on the map', style: EcoPaper.headline(size: 16)),
          const SizedBox(height: 4),
          Text('A solid pin is a published story. A dashed pin is a conversation under way; nothing is shown about it until the community agrees.',
              style: EcoPaper.body(size: 13.5, color: EcoPaper.inkSoft)),
          const SizedBox(height: 12),
          for (final r in rows)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Row(
                children: [
                  Container(
                    width: 14,
                    height: 14,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: r.published ? EcoPaper.navy : Colors.transparent,
                      border: Border.all(color: EcoPaper.navy, width: r.published ? 0 : 2),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(r.title, style: EcoPaper.sans(size: 14, weight: FontWeight.w700)),
                        Text('${r.where} · ${r.status}', style: EcoPaper.caption(size: 12, color: EcoPaper.inkSoft)),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  if (r.url != null)
                    TextButton(onPressed: () => openStory(r.url!), child: Text('Read', style: EcoPaper.sans(size: 13, weight: FontWeight.w700, color: EcoPaper.navy))),
                  TextButton(
                    onPressed: () => context.read<NavigationViewModel>().goToMapAt(r.lat, r.lng, zoom: 10, label: r.title),
                    child: Text('Map', style: EcoPaper.sans(size: 13, weight: FontWeight.w700, color: EcoPaper.navy)),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  /// Consent, in the open.
  static Widget howAStoryGetsHere() {
    const steps = [
      ('Invitation', 'A community or organisation asks, or accepts an invitation. EcoEyes never publishes about a group that has not agreed.'),
      ('Review of every chapter', 'The people in the story read and change every chapter before it is published. Disagreements stay in.'),
      ('Consent for names, faces and places', 'Each person decides whether their name, face, voice and home location appear.'),
      ('Withdrawal at any time', 'A story comes down when its community asks, with no reason required.'),
    ];
    return Container(
      decoration: EcoPaper.flat,
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text('How a story gets here', style: EcoPaper.headline(size: 16)),
          const SizedBox(height: 10),
          for (var i = 0; i < steps.length; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    width: 22,
                    height: 22,
                    alignment: Alignment.center,
                    decoration: const BoxDecoration(shape: BoxShape.circle, color: EcoPaper.navy),
                    child: Text('${i + 1}', style: EcoPaper.sans(size: 11, weight: FontWeight.w800, color: Colors.white)),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: RichText(
                      text: TextSpan(
                        style: EcoPaper.body(size: 13.5, color: EcoPaper.inkSoft),
                        children: [
                          TextSpan(text: '${steps[i].$1}. ', style: EcoPaper.sans(size: 13.5, weight: FontWeight.w800, color: EcoPaper.ink)),
                          TextSpan(text: steps[i].$2),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  static Widget _tag(String text, {bool dark = true}) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
          color: dark ? EcoPaper.navy.withValues(alpha: 0.85) : Colors.white.withValues(alpha: 0.9),
          borderRadius: BorderRadius.circular(999),
        ),
        child: Text(text, style: EcoPaper.sans(size: 11.5, weight: FontWeight.w700, color: dark ? Colors.white : EcoPaper.navy)),
      );
}

class _StoryPin {
  final String title;
  final String where;
  final String status;
  final bool published;
  final double lat;
  final double lng;
  final String? url;
  const _StoryPin(this.title, this.where, this.status, this.published, this.lat, this.lng, this.url);
}
