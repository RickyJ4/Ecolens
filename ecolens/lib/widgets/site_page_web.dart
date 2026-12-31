import 'dart:async';

// ignore: avoid_web_libraries_in_flutter, deprecated_member_use
import 'dart:html' as html;
import 'dart:ui_web' as ui_web;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:ecolens/viewmodels/navigation_viewmodel.dart';

final Map<String, html.IFrameElement> _frames = {};

/// While the side menu is open the page lets taps through, so tapping outside
/// the menu closes it.
void setSitePagesInteractive(bool on) {
  for (final f in _frames.values) {
    f.style.pointerEvents = on ? '' : 'none';
  }
}

/// The Community news feed: the page in web/news, shown inside the tab.
/// It is only created the first time the tab is opened, so it never slows the
/// map down.
class SitePage extends StatefulWidget {
  final String path;
  final String title;
  const SitePage({super.key, required this.path, required this.title});

  @override
  State<SitePage> createState() => _SitePageState();
}

class _SitePageState extends State<SitePage> {
  static final Set<String> _registered = {};
  String get _view => 'ecolens-page-${widget.path}';
  late final StreamSubscription<html.MessageEvent> _messages;

  @override
  void initState() {
    super.initState();
    if (_registered.add(_view)) {
      final path = widget.path, title = widget.title;
      ui_web.platformViewRegistry.registerViewFactory(_view, (int _) {
        return _frames[path] = html.IFrameElement()
          ..src = '$path/index.html'
          ..title = title
          ..style.border = 'none'
          ..style.width = '100%'
          ..style.height = '100%';
      });
    }
    _messages = html.window.onMessage.listen(_onMessage);
  }

  void _onMessage(html.MessageEvent event) {
    if (event.origin != html.window.location.origin) return;
    final data = event.data;
    if (data is! Map || data['source'] != 'ecolens-page') return;
    if (data['page'] != widget.path) return;
    final lat = data['lat'], lng = data['lng'], zoom = data['zoom'];
    if (data['type'] != 'map' || lat is! num || lng is! num || !mounted) return;
    context.read<NavigationViewModel>().goToMapAt(
          lat.toDouble(),
          lng.toDouble(),
          zoom: zoom is num ? zoom.toDouble() : 6,
          label: data['label']?.toString(),
        );
  }

  @override
  void dispose() {
    _messages.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => HtmlElementView(viewType: _view);
}
