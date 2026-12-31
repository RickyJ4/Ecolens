import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/material.dart';

/// Data access for the older dashboard and insight views.
///
/// The Gemini calls that lived here (regional economics, IUCN lookups,
/// land features, data-point "verification" and a "forensic" sector
/// analysis that named likely perpetrators) were removed on 29 Oct 2026:
/// they produced figures and attributions with no source behind them.
/// What remains reads the EcoLens analysis pipeline.
class DataService {
  // ═══════════════════════════════════════════════════════════════
  // SECTOR ANALYSIS
  // ═══════════════════════════════════════════════════════════════

  /// There is no sourced analysis of what drives change in a sector, so the
  /// answer says so instead of guessing. Kept for its two callers.
  Future<Map<String, String>> analyzeSectorCoordinates(
    double lat,
    double lng,
  ) async {
    return {
      'analysis': 'Analysis unavailable',
      'coordinates': '[$lat, $lng]',
      'note': 'No sourced analysis of causes exists for this sector; EcoEyes does not guess one.',
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // 🐍 PYTHON BACKEND LINK (Layer 9-13 Analysis)
  // ═══════════════════════════════════════════════════════════════

  Future<Map<String, dynamic>> getComprehensiveAnalysis(
    double lat,
    double lng,
  ) async {
    try {
      debugPrint("📡 Calling Python Pipeline for $lat, $lng...");

      // Call the HTTPS Callable Function 'analyze_location'
      // Note: Set timeout to 180s because ISRIC SoilGrids API is slow
      final result = await FirebaseFunctions.instance
          .httpsCallable(
            'analyze_location',
            options: HttpsCallableOptions(
              timeout: const Duration(seconds: 180),
            ),
          )
          .call({
            'lat': lat,
            'lng': lng,
            'habitat': 'Unknown', // Can be refined later
          });

      final data = result.data as Map<String, dynamic>;
      debugPrint("✅ Pipeline Response: ${data.keys.toList()}");
      return data;
    } catch (e) {
      debugPrint("❌ Pipeline Error: $e");
      // Return empty structure on failure to prevent crashes
      return {
        "error": e.toString(),
        "recovery_potential": {"score": 0, "level": "Unknown"},
        "comprehensive_analysis": {
          "executive_summary": "Analysis unavailable.",
        },
      };
    }
  }
}
