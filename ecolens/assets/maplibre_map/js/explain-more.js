/* ============================================================
   EcoLens ExplainMore — the meaning behind each step of a story.

   Explain draws the evidence. This file answers, for every step, the
   questions a reader asks next: what is the short answer (gist), why is
   it like this (why), who gains and who pays (who), and what has it to
   do with me (you). `key` says what the colours on the map are.

   gist only repeats numbers the step has measured or
   read. The rest is general knowledge, worded as "usually" or "often".
   Keyed by the step's heading.
   ============================================================ */
window.ExplainMore = (() => {
    'use strict';
    const p = (...a) => a.map(x => '<p>' + x + '</p>').join('');
    const FALSE = [['#C8102E', 'Living plants'], ['#8FA7B3', 'Roofs, roads, bare ground'], ['#0B1E33', 'Water']];

    return {
        // ---------------- a place ----------------
        'What people have changed here since the 1980s': {
            key: FALSE,
            why: p('Towns grow outward because open land at the edge is usually cheaper than building upward. A new road often comes first. Houses, car parks and shops follow it.', 'Green can also come back: a cleared forest regrows, a dump becomes a park, young street trees fill out.'),
            who: p('The landowner and the builder usually gain. People who rent, farm leased land or live downstream often pay, and they are rarely in the room when it is decided.', 'The satellite record starts in 1984. People lived on and cared for this land long before that, and in many countries they were pushed off it. No satellite saw it.'),
            you: p('Find your own street and drag the line over it. Hard ground gets hotter in summer and sends rain straight to the drains.', 'Next time a building plan is up for comment near you, this is the picture to bring.'),
        },
        'The ground, drawn by laser': {
            why: p('Rivers, ice and landslides carved most of this shape. People then flattened, filled and straightened it: a dead straight edge is nearly always ours.'),
            who: p('Lidar flights cost a lot of money, so wealthy areas are mapped first and most often. Places without one plan for floods and landslides half blind.'),
            you: p('Zoom to your home. Are you on a rise, a slope, or the flat low part? The flat low part next to a river or the sea is usually the first to get wet.'),
        },
        'High ground and low ground': {
            why: p('Rivers, ice and landslides carved most of this shape. People then flattened, filled and straightened it. The shape decides where water goes, long before anyone builds on it.'),
            who: p('High ground with a view often costs more. In many cities the cheaper homes stand on the low, wet ground, and so does the flood.'),
            you: p('Find the name nearest to you. If you are on the low list, know which way is uphill from your door, and keep papers and medicine off the floor in the wet season.'),
        },
        'Where it gets hottest': {
            key: (d) => { const [a, b] = d.range || [0, 0], t = (k) => 'about ' + Math.round(a + (b - a) * k) + '°C'; return [['#FCFFA4', b + '°C or hotter'], ['#F98E09', t(0.75)], ['#8A226A', t(0.4)], ['#0B0724', a + '°C or cooler']]; },
            why: p('Leaves shade the ground and breathe out water, and that cools the air the way sweat cools you. Dark roofs and tar do the opposite: they soak up sun all day and give the heat back at night.'),
            who: p('Studies of many cities, most of them in the United States, find that poorer areas have fewer trees and hotter streets. The people there are also less likely to have air conditioning, or a boss who lets them stop working at noon.'),
            you: p('Look for the brightest patch near you. Is it a car park, a shopping centre, a school yard? Trees, light-coloured roofs and grass in that one spot help everyone around it.'),
        },
        'Who feels it here': {
            why: p('What covers the ground decides what the weather does to you. The same storm soaks into a forest and runs off a car park.'),
            who: p('Those who chose this mix of roofs, fields and trees are often not the ones living with the result. Low flats, basements and mobile homes take the water first.'),
            you: p('Your drains, your summer heat and part of your food all depend on this mix. If it is nearly all town, your cooling and flood protection come from someone else’s land.'),
        },
        'The animals that live here': {
            why: p('Most animals in trouble lost their home before anything else hurt them. One big forest cut into small pieces by roads holds fewer kinds of animals than the same forest left whole.'),
            who: p('An animal has no lawyer. The company that clears a wetland rarely pays for what lived in it, and often neither do the people who buy what is made there.'),
            you: p('Fewer insects mean less pollination for fruit and vegetables. Lost wetlands mean more flooding. Take a photo of an animal near you and upload it to iNaturalist, and it can become a dot on this map.'),
        },
        'Follow one of them through the year': {
            why: p('Birds travel to follow food and long summer days. Many go back to the same few stops every year, because they have nowhere else to refuel.'),
            who: p('A bird does not know borders. One country can protect its nesting place while another drains the marsh where it rests, and it loses either way.'),
            you: p('The bird outside your window may need several countries to stay whole. Bright lights at night and glass kill many travelling birds: dark windows in spring and autumn help.'),
        },
        'Is it seen more or less than before?': {
            why: p('A smaller share can mean fewer of them, or that they moved, or that other birds are being reported more. Lost feeding ground, pesticides and warmer winters are common causes of real change.'),
            you: p('This record exists because ordinary people wrote down what they saw. It is one of the few parts of science you can join today with a phone.'),
        },
        'Plants, summer by summer since 1984': {
            key: [['#FFFFE5', 'No living plants'], ['#ADDD8E', 'Thin or dry'], ['#238443', 'Healthy'], ['#004529', 'Thick, like forest']],
            why: p('Healthy leaves soak up red light and bounce back near-infrared light. The satellite compares the two and gives each spot a score. Scientists call it <b>NDVI</b>. Farmers use the same score to see which field needs water.'),
            who: p('A golf course and a rainforest can both score high. The number sees green. It does not see who is allowed in, or whether anything lives there.'),
            you: p('Pale in one year only is often just a dry summer. Pale from some year on, for good, is a decision somebody made. Find one near you and look up what was built there.'),
        },
        'Storms that came this way since 1980': {
            key: (d) => d.n.storms.length ? [['#B00020', 'Hurricane strength when closest'], ['#5C7A99', 'Weaker']] : [],
            gist: (d, x, X) => d.n.storms.length ? d.n.storms.length + ' tropical storms have passed within ' + d.n.radiusKm + ' km since 1980.' : 'No tropical storm on record has come close here since 1980.',
            why: p('Storms follow warm water and the big winds that steer them, so the same coasts are hit again and again.'),
            who: p('After a storm, people with insurance rebuild. People without it often sell cheap and leave, and the coast slowly changes hands.'),
            you: p('If red lines cross your area, the useful question is not whether but when. If none do, storms still move the price of your food and fuel.'),
        },
        'Big earthquakes near here since 1900': {
            key: [['#B00020', 'The three biggest'], ['#8A6BBE', 'Size 5.5 or more'], ['#14241A', 'Here']],
            gist: (d) => d.length ? 'Biggest since 1900: size ' + d[0].properties.mag.toFixed(1) + ', in ' + new Date(d[0].properties.time).getUTCFullYear() + '.' : '',
            why: p('The Earth’s skin is made of plates that push on each other. Where they meet, the ground sticks, bends and then jumps.'),
            who: p('Strong building rules save lives, but fixing old buildings costs money. So the oldest, cheapest homes are often the most dangerous ones.'),
            you: p('Look at how close the dots are to you. If they are close, ask when your building was built, and keep heavy things off the shelf above your bed.'),
        },
        'How the country has fared over the years': {
            why: p('Three things decide how bad a disaster is: the event itself, how many people live in its way, and how ready they are. Only the first one is nature.'),
            who: p('These figures count people who had to move. They do not say who got help, who could go home, or who was already poor before it began.'),
            you: p('A bad year in the chart usually shows up later in food prices, insurance costs and taxes, even far from the flood or fire.'),
        },
        'How its farmers have fared': {
            why: p('Better seed, fertilizer and watering push harvests up. Drought, flood, war and high prices for fuel and fertilizer pull them down.'),
            who: p('A big farm can live through one bad year. A small one may have to sell its animals or its land, and rarely gets it back.'),
            you: p('Grain feeds you twice: as bread or rice, and as the feed behind milk, eggs and meat. A bad harvest reaches your shop a few months later.'),
        },
        'How this ties to climate goals, and to you': {
            why: p('Burning coal, oil and gas adds a blanket of gas around the Earth. Most of the extra heat goes into the sea, and warm seas and warm air drive wilder weather.'),
            who: p('The richest tenth of people cause about half of the world’s carbon pollution. The poorest half cause less than a tenth of it, and usually have the least protection. (Oxfam and the Stockholm Environment Institute, for 2019.)'),
            you: p('What tends to matter most at home: how you heat it, how you travel, how much beef you eat and how much food you throw away. What matters more: who you vote for, and what your town allows to be built.'),
        },

        // ---------------- fire ----------------
        'See it from space': {
            why: p('Fire leaves ash and bare soil. Ash is dark, so burnt land shows up as a stain on the picture.'),
            you: p('This is the same free satellite anyone can use. You can check a news story about a fire yourself, a few days later.'),
        },
        'See what your eyes cannot': {
            key: [['#4C9A2A', 'Living plants'], ['#8B2E16', 'Burnt or bare'], ['#FF8C1A', 'Flame or fresh heat']],
            why: p('Living leaves are full of water, and water soaks up this kind of light. Burnt ground has no water left, so it lights up. That is how the burn becomes so easy to see.'),
            you: p('Smoke hides a fire from cameras and from people on the ground. This light gets through thin smoke, so it helps show crews where the edge is.'),
        },
        'How much really burnt?': {
            gist: (d, x, X) => d.km2 != null ? X.num(d.km2 * 100) + ' hectares changed the way burnt ground does.' : '',
            why: p('Not everything inside a fire line burns. Wind and wet ground leave green islands, and animals and seeds that survive there start the regrowth.'),
            who: p('The burnt area on paper decides who gets help. If a family’s field is left out of the line, it can be left out of the money too.'),
        },
        'Why here, why now?': {
            why: p('Three things make a big fire: dry plants, wind and a spark. In many countries most fires are started by people, by accident or to clear land.', 'Decades of putting out every small fire can also leave more wood lying around for the big one. Many Indigenous people burnt land gently on purpose to prevent that, and in many places they were banned from doing it.'),
            you: p('A hotter, drier world makes long fire seasons more likely. Smoke travels hundreds of kilometres, so this can be your air next week.'),
        },
        'One fire, or part of something bigger?': {
            key: [['#B00020', 'Far more fire than chance'], ['#F2B705', 'Some fire, nothing special']],
            why: p('Fires crowd together where the weather is dry, or where many people clear land at the same time of year. The map tests whether a crowd is too big to be luck. Scientists call this a <b>hot spot test (Gi*)</b>.'),
            who: p('A red region is easy to blame on farmers with matches. Ask who buys what is grown on the cleared land.'),
        },

        // ---------------- flood ----------------
        'Radar: seeing through the cloud': {
            key: [['#000', 'Smooth water'], ['#7A7A7A', 'Fields and trees'], ['#E8E8E8', 'Towns'], ['#1E78FF', 'New water'], ['#FF8C00', 'Water gone']],
            gist: (d, x) => x && x.verdict ? window.RadarRead.gist(x) : '',
            why: p('Cloud blocks normal cameras. Radar gets through it, day or night. It is like shouting and listening for the echo. Rough ground sends the sound back. Flat water bounces it away, so it looks black.'),
            you: p('This is often the first view of a flood anyone gets, because the storm that caused it hides the ground for days.'),
        },
        'Where the new water is': {
            key: [['#1E78FF', 'New water']],
            gist: (d, x, X) => d.verdict ? window.RadarRead.gist(d) : '',
            why: p('Water goes to the lowest place. Roads and walls built across a flood plain can hold it there longer than nature would.'),
            who: p('A wall that keeps one town dry often sends the water on to the next one.'),
        },
        'Has water been here before?': {
            key: [['#3A2BD6', 'Nearly always water'], ['#E0559C', 'Sometimes water']],
            why: p('A flood plain is part of the river. It is dry most years, so it looks safe, and it gets built on.'),
            who: p('The builder is often long gone when the water returns. The buyer may never have been told.'),
            you: p('Look for pink where people live now. That is a flood that has already happened once and can happen again.'),
        },

        // ---------------- drought ----------------
        'Look closer: are the plants dying?': {
            key: FALSE,
            why: p('Thirsty plants shut their leaves to save water, stop growing, then turn brown. The satellite sees them fade weeks before a harvest is lost.'),
            you: p('Governments and food agencies watch pictures like this to send help early. Whether they do is a choice, not a lack of warning.'),
        },
        'How much green was lost?': {
            key: [['#FF8C00', 'Healthy last year, not now']],
            gist: (d, x, X) => d.km2 != null ? X.area(d.km2) + ' of healthy plants last year are not healthy now.' : '',
            who: p('A farm with a deep well stays green while the field next door dies. Look for sharp green shapes in the brown: that is often somebody who can pay for water.'),
        },
        'Why is it so dry?': {
            why: p('Less rain is one part. Heat is the other: warm air pulls more water out of soil and leaves, so the same rain does less.', 'Water taken upstream for cities, dams and big farms can turn a dry spell into a disaster.'),
        },

        // ---------------- storm, quake ----------------
        'Who gets which wind': { why: p('Wind force grows much faster than its speed: twice the speed pushes about four times as hard. That is why the step from 90 to 120 km/h breaks so much more.') },
        'Its fuel: warm sea': { why: p('Warm water rises into the storm as vapour, and gives its heat back when it turns to rain. That heat is the engine. Over land or cold water the engine stops.') },
        'How hard did the ground shake?': { why: p('Soft, wet or filled ground shakes harder and longer than rock. Two streets can feel two different earthquakes.'), who: p('Cheap housing is often built on exactly that soft ground, because nobody else wanted it.') },
        'Will it shake again?': { you: p('After a strong quake, stay out of cracked buildings even if they are still standing.') },
    };
})();
