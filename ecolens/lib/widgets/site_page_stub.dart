import 'package:flutter/material.dart';
import 'package:ecolens/views/community_screen.dart';

/// Phones without the web pages keep the app's own Community screen.
class SitePage extends StatelessWidget {
  final String path;
  final String title;
  const SitePage({super.key, required this.path, required this.title});

  @override
  Widget build(BuildContext context) => path == 'community'
      ? const CommunityScreen()
      : const Center(child: Text('News is on the website.'));
}

void setSitePagesInteractive(bool on) {}
