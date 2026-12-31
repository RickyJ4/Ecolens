from agents.gfw_ingestion_agent import GFWIngestionAgent
from agents.firms_fire_agent import FIRMSFireAgent
from agents.verification_agent import VerificationAgent
from agents.soil_analysis_agent import SoilAnalysisAgent
from agents.terrain_analysis_agent import TerrainAnalysisAgent
from agents.hydrology_analysis_agent import HydrologyAnalysisAgent
from agents.sentinel_verification_agent import SentinelVerificationAgent
from agents.biodiversity_agent import BiodiversityAgent
from services.land_feature_service import LandFeatureService
from services.biodiversity_service import BiodiversityService
from services.trend_service import TrendAnalysisService
from services.human_impact_service import HumanImpactService
from services.reforestation_service import ReforestationService
from services.worldpop_service import WorldPopService
from services.historical_analysis_service import HistoricalAnalysisService
from services.professional_gis_service import ProfessionalGISService
from services.financial_service import FinancialService
from services.firebase_service import save_report
from models.risk_prediction_model import RiskPredictionModel
from datetime import datetime
import json


class IntelligencePipeline:
    def __init__(self):
        self.gfw = GFWIngestionAgent()
        self.firms = FIRMSFireAgent()
        self.verify = VerificationAgent()
        self.land = LandFeatureService()
        self.biodiversity = BiodiversityService()
        self.trends = TrendAnalysisService(self.gfw)
        self.human_impact = HumanImpactService()
        self.reforestation = ReforestationService()
        self.worldpop = WorldPopService()
        # Layer 9-12 agents/services
        self.soil = SoilAnalysisAgent()
        self.terrain = TerrainAnalysisAgent()
        self.hydrology = HydrologyAnalysisAgent()
        self.historical = HistoricalAnalysisService(self.gfw)
        # Layer 14-20: Professional enhancements
        self.sentinel = SentinelVerificationAgent()
        self.gis = ProfessionalGISService()
        self.risk_model = RiskPredictionModel()
        self.biodiversity_agent = BiodiversityAgent()
        self.financial = FinancialService()

    def analyze_location(self, lat: float, lng: float, habitat: str = 'Unknown'):
        """
        ON-DEMAND LOCATION ANALYSIS
        
        Called by the frontend to analyze a specific coordinate.
        Returns: Soil, Terrain, Hydrology, Historical, and AI Analysis.
        """
        print(f"🌍 Analyzing location: {lat}, {lng} ({habitat})")
        
        intelligence = {}
        
        # Create a 0.1 degree bounding box around the point
        bbox = {
            'min_lat': lat - 0.05,
            'max_lat': lat + 0.05,
            'min_lng': lng - 0.05,
            'max_lng': lng + 0.05
        }
        
        # Create a synthetic hotspot for historical analysis
        hotspot = {
            'region': habitat,
            'lat': lat,
            'lng': lng,
            'gfw_area__ha': 100  # Default area for on-demand analysis
        }
        
        # Layer 9: Soil Analysis
        print("🌱 Layer 9: Soil Analysis...")
        try:
            soil_data = self.soil.analyze(lat, lng)
            intelligence['soil_analysis'] = soil_data
        except Exception as e:
            print(f"⚠️ Soil analysis failed: {e}")
            intelligence['soil_analysis'] = {}
        
        # Layer 10: Terrain Analysis - takes bbox only
        print("🏔️ Layer 10: Terrain Analysis...")
        try:
            terrain_data = self.terrain.analyze(bbox)
            intelligence['terrain_analysis'] = terrain_data
        except Exception as e:
            print(f"⚠️ Terrain analysis failed: {e}")
            intelligence['terrain_analysis'] = {}
        
        # Layer 11: Hydrology Analysis - takes lat, lng, bbox, habitat_type
        print("💧 Layer 11: Hydrology Analysis...")
        try:
            hydrology_data = self.hydrology.analyze(lat, lng, bbox, habitat)
            intelligence['hydrology_analysis'] = hydrology_data
        except Exception as e:
            print(f"⚠️ Hydrology analysis failed: {e}")
            intelligence['hydrology_analysis'] = {}
        
        # Layer 12: Historical Trends - takes hotspot, bbox, fire_history
        print("📈 Layer 12: Historical Analysis...")
        try:
            historical_data = self.historical.analyze(hotspot, bbox)
            intelligence['historical_analysis'] = historical_data
        except Exception as e:
            print(f"⚠️ Historical analysis failed: {e}")
            intelligence['historical_analysis'] = {}
        
        # Layer 13: Calculate Recovery Potential
        print("🧠 Layer 13: Comprehensive Analysis...")
        try:
            recovery_score = self._calculate_recovery_potential(intelligence)
            intelligence['recovery_potential'] = recovery_score
            intelligence['comprehensive_analysis'] = {
                'success_probability': self._estimate_success_probability(intelligence),
                'action_plan': self._generate_action_plan(intelligence, lat, lng)
            }
        except Exception as e:
            print(f"⚠️ Comprehensive analysis failed: {e}")
            intelligence['recovery_potential'] = {'score': 50}
            intelligence['comprehensive_analysis'] = {}
        
        # Layer 14: Sentinel-2 Verification
        print("🛰️ Layer 14: Sentinel-2 Verification...")
        try:
            sentinel_data = self.sentinel.verify_with_sentinel(
                lat, lng,
                alert_date=datetime.utcnow(),
                area_ha=hotspot['gfw_area__ha']
            )
            intelligence['sentinel_verification'] = sentinel_data
        except Exception as e:
            print(f"⚠️ Sentinel verification failed: {e}")
            intelligence['sentinel_verification'] = {"available": False, "error": str(e)}
        
        # Layer 15: Professional GIS Analysis
        print("🗺️ Layer 15: Professional GIS Analysis...")
        try:
            gis_data = self.gis.comprehensive_analysis(
                lat, lng, bbox,
                deforestation_area_ha=hotspot['gfw_area__ha'],
                habitat_type=habitat
            )
            intelligence['gis_analysis'] = gis_data
        except Exception as e:
            print(f"⚠️ GIS analysis failed: {e}")
            intelligence['gis_analysis'] = {"available": False, "error": str(e)}
        
        # Layer 16: ML Risk Prediction
        print("🎯 Layer 16: Rule-Based Risk Prediction...")
        try:
            # Build intelligence data structure for rule-based scoring
            # This provides more accurate results than the ML model trained on limited data
            risk_intelligence = {
                'fire_data': intelligence.get('fire_data', {}),
                'vegetation_health': {
                    'current_ndvi': intelligence.get('vegetation_analysis', {}).get('ndvi', {}).get('current'),
                    'ndvi_change': intelligence.get('vegetation_analysis', {}).get('ndvi', {}).get('change_percent'),
                    **intelligence.get('vegetation_analysis', {})
                },
                'protected_areas': {
                    'is_protected': intelligence.get('gis_analysis', {}).get('proximity_analysis', {}).get('nearest_protected_area', {}).get('distance_km', 999) < 1,
                    'nearest_distance_km': intelligence.get('gis_analysis', {}).get('proximity_analysis', {}).get('nearest_protected_area', {}).get('distance_km', 999),
                    **intelligence.get('protected_areas', {})
                },
                'proximity': {
                    'roads': intelligence.get('gis_analysis', {}).get('proximity_analysis', {}).get('nearest_road', {}),
                    'settlements': intelligence.get('gis_analysis', {}).get('proximity_analysis', {}).get('nearest_settlement', {}),
                    **intelligence.get('gis_analysis', {}).get('proximity_analysis', {})
                },
                'human_impacts': intelligence.get('human_impacts', {}),
                'historical_analysis': intelligence.get('gfw_data', intelligence.get('historical_analysis', {})),
                'gfw_data': intelligence.get('gfw_data', {})
            }
            risk_prediction = self.risk_model.predict_risk(None, intelligence_data=risk_intelligence)
            intelligence['risk_prediction'] = risk_prediction
        except Exception as e:
            print(f"⚠️ Risk prediction failed: {e}")
            intelligence['risk_prediction'] = {"available": False, "error": str(e)}

        # Layer 17: Biodiversity Analysis (Species at risk & thriving species)
        print("🦜 Layer 17: Biodiversity Analysis...")
        try:
            biodiversity_data = self.biodiversity_agent.analyze(
                lat, lng, habitat,
                soil_data=intelligence.get('soil_analysis', {}),
                terrain_data=intelligence.get('terrain_analysis', {}),
                hydrology_data=intelligence.get('hydrology_analysis', {})
            )
            intelligence['biodiversity_analysis'] = biodiversity_data
        except Exception as e:
            print(f"⚠️ Biodiversity analysis failed: {e}")
            intelligence['biodiversity_analysis'] = {"available": False, "error": str(e)}

        # Layer 18: Financial Analysis (Verified regional costs)
        print("💰 Layer 18: Financial Analysis...")
        try:
            area_ha = hotspot.get('gfw_area__ha', 100)
            financial_analysis = self.financial.calculate_loss_vs_restoration(
                lat, lng, area_ha,
                soil_data=intelligence.get('soil_analysis'),
                forest_type=None  # Auto-detect from coordinates
            )
            intelligence['financial_analysis'] = financial_analysis

            # Also populate economic_impacts in a standardized format
            intelligence['economic_analysis'] = {
                "restoration_cost_usd": financial_analysis.get('restoration_cost_usd', 0),
                "ecosystem_loss_30yr_usd": financial_analysis.get('ecosystem_loss_30yr_usd', 0),
                "carbon_social_cost_usd": financial_analysis.get('carbon_social_cost_usd', 0),
                "total_loss_if_deforested_usd": financial_analysis.get('total_loss_if_deforested_usd', 0),
                "cost_benefit_ratio": financial_analysis.get('cost_benefit_ratio', 0),
                "break_even_years": financial_analysis.get('break_even_years'),
                "annual_ecosystem_value_usd": financial_analysis.get('detailed_analysis', {}).get('ecosystem_services', {}).get('annual_value_usd', 0),
                "sources": financial_analysis.get('sources', {})
            }
            print(f"✅ Restoration: ${financial_analysis.get('restoration_cost_usd', 0):,.0f} | Loss if deforested: ${financial_analysis.get('total_loss_if_deforested_usd', 0):,.0f}")
        except Exception as e:
            print(f"⚠️ Financial analysis failed: {e}")
            intelligence['financial_analysis'] = {"available": False, "error": str(e)}
            intelligence['economic_analysis'] = {}

        print(f"✅ Analysis complete for {lat}, {lng}")
        return intelligence

    def _calculate_recovery_potential(self, intelligence):
        """Calculate recovery potential score based on soil, terrain, hydrology"""
        score = 50  # Base score
        
        # Boost for good soil - handle nested dict structure
        soil = intelligence.get('soil_analysis', {})
        ph_data = soil.get('ph', {})
        ph_value = ph_data.get('value', 6.5) if isinstance(ph_data, dict) else (ph_data if isinstance(ph_data, (int, float)) else 6.5)
        if isinstance(ph_value, (int, float)) and 5.5 <= ph_value <= 7.5:
            score += 10
        
        fertility = soil.get('fertility', {})
        organic_carbon = fertility.get('organic_carbon', 0) if isinstance(fertility, dict) else 0
        if isinstance(organic_carbon, (int, float)) and organic_carbon > 2:
            score += 10
            
        # Reduce for difficult terrain - handle nested dict structure
        terrain = intelligence.get('terrain_analysis', {})
        slope_data = terrain.get('slope', {})
        slope = slope_data.get('mean_degrees', 0) if isinstance(slope_data, dict) else (slope_data if isinstance(slope_data, (int, float)) else 0)
        if isinstance(slope, (int, float)):
            if slope > 15:
                score -= 15
            elif slope > 8:
                score -= 5
            
        # Boost for water access - handle nested dict structure
        hydro = intelligence.get('hydrology_analysis', {})
        water_access = hydro.get('water_accessibility', {})
        rating = water_access.get('rating', 'Unknown') if isinstance(water_access, dict) else water_access
        if rating == 'High':
            score += 15
        elif rating == 'Medium':
            score += 5
            
        return {'score': max(0, min(100, score))}

    def _estimate_success_probability(self, intelligence):
        """Estimate restoration success probability"""
        score = intelligence.get('recovery_potential', {}).get('score', 50)
        if score >= 75:
            return 'High (>75%)'
        elif score >= 50:
            return 'Moderate (50-75%)'
        else:
            return 'Low (<50%)'

    def _generate_action_plan(self, intelligence, lat, lng):
        """Generate action plan based on analysis"""
        actions = []
        
        # Soil recommendations - handle nested dict structure
        soil = intelligence.get('soil_analysis', {})
        ph_data = soil.get('ph', {})
        ph_value = ph_data.get('value', 6.5) if isinstance(ph_data, dict) else (ph_data if isinstance(ph_data, (int, float)) else 6.5)
        if isinstance(ph_value, (int, float)):
            if ph_value < 5.5:
                actions.append({'priority': 'High', 'action': 'Apply lime to raise soil pH'})
            elif ph_value > 7.5:
                actions.append({'priority': 'Medium', 'action': 'Apply sulfur to lower soil pH'})
            
        # Terrain recommendations - handle nested dict structure
        terrain = intelligence.get('terrain_analysis', {})
        slope_data = terrain.get('slope', {})
        slope = slope_data.get('mean_degrees', 0) if isinstance(slope_data, dict) else (slope_data if isinstance(slope_data, (int, float)) else 0)
        if isinstance(slope, (int, float)) and slope > 15:
            actions.append({'priority': 'High', 'action': 'Implement terracing to prevent erosion'})
            
        # Hydrology recommendations - handle nested dict structure
        hydro = intelligence.get('hydrology_analysis', {})
        water_access = hydro.get('water_accessibility', {})
        rating = water_access.get('rating', 'Unknown') if isinstance(water_access, dict) else water_access
        if rating == 'Low':
            actions.append({'priority': 'High', 'action': 'Install irrigation infrastructure'})
            
        # Default action
        if not actions:
            actions.append({'priority': 'Medium', 'action': 'Begin seedling plantation program'})
            
        return {'immediate': actions[:3], 'long_term': [{'action': 'Establish monitoring program'}]}
