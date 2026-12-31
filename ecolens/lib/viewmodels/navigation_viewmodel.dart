import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// Pending fly-to request for the Map tab.
class MapFlyTarget {
  final double lat;
  final double lng;
  final double zoom;
  final String? label;

  /// Map layer pills to switch on when arriving, by pill key
  /// (for example `impacts`, `affected`). Empty leaves the map as it was.
  final List<String> layers;

  /// What the map should open on arrival, beyond flying there:
  ///   {'event': {'type': 'TC', 'id': '1001345', 'episode': '5'}}  opens the
  ///     event in Understand (step 1 of the shared journey);
  ///   {'explore': true}  opens Explore (step 2, the Landsat/Sentinel
  ///     comparison) for the place at lat/lng named by [label].
  final Map<String, dynamic> extra;
  final DateTime requestedAt;

  MapFlyTarget(this.lat, this.lng,
      {this.zoom = 9, this.label, this.layers = const [], this.extra = const {}})
      : requestedAt = DateTime.now();
}

class NavigationViewModel extends ChangeNotifier {
  int _selectedIndex = 0;
  MapFlyTarget? _pendingFlyTarget;

  int get selectedIndex => _selectedIndex;
  MapFlyTarget? get pendingFlyTarget => _pendingFlyTarget;

  void setIndex(int index) {
    _selectedIndex = index;
    _showTabInAddress();
    notifyListeners();
  }

  /// Keep the open tab in the address, so Back from a story page and a reload
  /// return to it instead of starting on the map.
  void _showTabInAddress() {
    SystemNavigator.routeInformationUpdated(
      uri: Uri.parse(const ['/', '/community', '/news'][_selectedIndex]),
      replace: true,
    );
  }

  /// Switch to the Map tab and signal the map to fly to a specific location.
  /// The map screen should read [pendingFlyTarget] after index changes.
  void goToMapAt(
    double lat,
    double lng, {
    double zoom = 9,
    String? label,
    List<String> layers = const [],
    Map<String, dynamic> extra = const {},
  }) {
    _pendingFlyTarget = MapFlyTarget(lat, lng,
        zoom: zoom, label: label, layers: layers, extra: extra);
    _selectedIndex = 0;
    _showTabInAddress();
    notifyListeners();
  }

  /// Called by the map screen once it has consumed the fly target.
  void clearFlyTarget() {
    _pendingFlyTarget = null;
  }
}
