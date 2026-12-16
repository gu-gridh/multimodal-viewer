//helper to check if point is in the circle
        function pointInsideCircle(x, y, circle) {
            const dx = x - circle.x;
            const dy = y - circle.y;

            return Math.sqrt(dx * dx + dy * dy) < circle.r;
        }
        //then check if the point is in the required circle-sets
        function pointMatchesSets(x, y, requiredSets, circles) {
            const margin = 14; //margin to avoid points being too close to the edge of the circle
            return Object.entries(circles).every(([name, circle]) => {
                const dx = x - circle.x;
                const dy = y - circle.y;
                const distance = Math.sqrt(dx * dx + dy * dy);
                
                const required = requiredSets.includes(name);

                if (required) {
                    return distance < circle.r - margin;
                } else {
                    return distance > circle.r + margin;
                }
            });
        }

        //then find a position that matches the required sets
        function findPosition(sets, circles, width, height) {
            const padding = 25;

            for (let attempt = 0; attempt < 10000; attempt++) {
                const x =
                    padding +
                    Math.random() * (width - padding * 2);

                const y =
                    padding +
                    Math.random() * (height - padding * 2);

                if (pointMatchesSets(x, y, sets, circles)) {
                    return { x, y };
                }
            }

            return {
                x: width / 2,
                y: height / 2
            };
        }

        //helper to check if a position overlaps with existing stones
        function overlapsExistingStone(position, positions, minDistance = 32) {
            return positions.some(existing => {
                const dx = position.x - existing.x;
                const dy = position.y - existing.y;

                return Math.sqrt(dx * dx + dy * dy) < minDistance;
            });
        }

        function findStonePosition(sets, circles, width, height, existingPositions) {
            const padding = 25;

            for (let attempt = 0; attempt < 5000; attempt++) {
                const x =
                    padding +
                    Math.random() * (width - padding * 2);

                const y =
                    padding +
                    Math.random() * (height - padding * 2);

                const position = { x, y };

                if (
                    pointMatchesSets(x, y, sets, circles) &&
                    !overlapsExistingStone(
                        position,
                        existingPositions
                    )
                ) {
                    return position;
                }
            }
            return null;
        }



        function addRunestones(svg, stones, circles, width, height) {
            const positions = [];
            const markerSize = 18;

            const params = new URLSearchParams(window.location.search);
            const selectedId = params.get('q')?.split('/')[0];

            // hover tooltip for runestones
            const tooltip = svg.append('g')
                .attr('class', 'runestone-tooltip')
                .style('display', 'none')

            tooltip.append('rect')
                .attr('rx', 4)
                .attr('ry', 4);

            tooltip.append('text')
                .attr('x', 10)
                .attr('y', 20);

            stones.forEach(stone => {
                const position = findStonePosition(
                    stone.sets,
                    circles,
                    width,
                    height,
                    positions
                );

                if (!position) {
                    return;
                }

                positions.push(position);

                const group = svg.append('g')
                    .attr('class', 'runestone')
                    .attr('data-id', stone.id)
                    .attr(
                        'data-unknown',
                        stone.isUnknown ? 'true' : 'false'
                    )
                    .attr(
                        'transform',
                        `translate(${position.x}, ${position.y})`
                    )
                    .on('mouseenter', function () {
                        const text = tooltip.select('text');

                        text.text(stone.name || stone.id);

                        const bbox = text.node().getBBox();

                        tooltip.select('rect')
                            .attr('width', bbox.width + 20)
                            .attr('height', bbox.height + 12)
                            .attr('x', 0)
                            .attr('y', 2);

                        tooltip
                            .attr(
                                'transform',
                                `translate(
                                    ${position.x + markerSize / 2 + 8},
                                    ${position.y - 14}
                                )`
                            )
                            .style('display', null);

                        tooltip.raise();
                    })
                    .on('mouseleave', function () {
                        tooltip.style('display', 'none');
                    })
                    .on('click', function () {
                        selectRunestone(stone);
                    });

                group.append('rect')
                    .attr('x', -markerSize / 2)
                    .attr('y', -markerSize / 2)
                    .attr('width', markerSize)
                    .attr('height', markerSize)
                    .attr('fill', () => {
                        if (String(stone.id) === String(selectedId)) {
                            return STONE_COLORS.selected;
                        }

                        if (stone.isUnknown) {
                            return STONE_COLORS.unknown;
                        }

                        return STONE_COLORS.normal;
                    });
            });
        }

        //helper to find position of outside venn circles
        function findOutsideStonePosition(
            circles,
            width,
            height,
            existingPositions
        ) {
            const padding = 20;
            const minOffset = 25;
            const maxOffset = 70;

            const circleList = Object.values(circles);

            for (let attempt = 0; attempt < 5000; attempt++) {
                // Pick one of the circles randomly
                const circle =
                    circleList[
                        Math.floor(Math.random() * circleList.length)
                    ];

                // Random angle around that circle
                const angle = Math.random() * Math.PI * 2;

                // Random distance just outside its edge
                const offset =
                    minOffset +
                    Math.random() * (maxOffset - minOffset);

                const distance = circle.r + offset;

                const x =
                    circle.x +
                    Math.cos(angle) * distance;

                const y =
                    circle.y +
                    Math.sin(angle) * distance;

                const position = { x, y };

                // Keep it inside the SVG
                if (
                    x < padding ||
                    x > width - padding ||
                    y < padding ||
                    y > height - padding
                ) {
                    continue;
                }

                // Must be outside ALL circles
                const outsideAllCircles =
                    circleList.every(otherCircle => {
                        const dx = x - otherCircle.x;
                        const dy = y - otherCircle.y;

                        const distanceToCircle =
                            Math.sqrt(dx * dx + dy * dy);

                        return distanceToCircle >
                            otherCircle.r + 10;
                    });

                if (!outsideAllCircles) {
                    continue;
                }

                // Avoid overlapping other outside stones
                if (
                    overlapsExistingStone(
                        position,
                        existingPositions,
                        32
                    )
                ) {
                    continue;
                }

                return position;
            }

            return null;
        }

        function addOutsideRunestones(svg, stones, circles, width, height) {
            const markerSize = 18;
            const positions = [];

            const params = new URLSearchParams(window.location.search);
            const selectedId = params.get('q')?.split('/')[0];

            stones.forEach(stone => {
                const position = findOutsideStonePosition(
                    circles,
                    width,
                    height,
                    positions
                );

                if (!position) {
                    return;
                }

                positions.push(position);

                const group = svg.append('g')
                    .attr('class', 'runestone outside-runestone')
                    .attr('data-id', stone.id)
                    .attr('data-unknown', 'true')
                    .attr(
                        'transform',
                        `translate(${position.x}, ${position.y})`
                    )
                    .on('click', function (event) {
                        event.stopPropagation();
                        selectRunestone(stone);
                    });

                group.append('rect')
                    .attr('x', -markerSize / 2)
                    .attr('y', -markerSize / 2)
                    .attr('width', markerSize)
                    .attr('height', markerSize)
                    .attr(
                        'fill',
                        String(stone.id) === String(selectedId)
                            ? STONE_COLORS.selected
                            : STONE_COLORS.unknown
                    );
            });
        }


        function clearSelectedRunestone() {
            // Remove q from URL
            const url = new URL(window.location.href);
            url.searchParams.delete('q');

            // Hide the navigation bar
            document.getElementById('nav-bar').style.display = 'none';

            document.getElementById('viewer-images')
                .style.display = 'none';
            document.getElementById('viewer-texturedmesh')
                .style.display = 'none';

            window.history.pushState(
                {},
                '',
                url.pathname
            );

            // Restore colors in the Venn diagram
            d3.selectAll('.runestone').each(function () {
                const group = d3.select(this);

                const isUnknown =
                    group.attr('data-unknown') === 'true';

                group.select('rect')
                    .attr(
                        'fill',
                        isUnknown
                            ? '#999'
                            : '#ffc76a'
                    );
            });

            // Reset right viewer to empty metadata page
            activeViewer = 'metadata';

            const iframe =
                document.getElementById('right-iframe');

            iframe.src =
                '/viewer/projects/runes/metadata/metadata.html';

            moduleSwitcherRight();
        }

 async function selectRunestone(stone) {
    const url = new URL(window.location.href);
    url.searchParams.set('q', stone.id);
    window.history.pushState({}, '', url);
    //check what viewer
    await updateViewerAvailability(stone.id);
    changeRightViewer('metadata');
    // show right pane on mobile
    document
        .getElementById('main-content')
        .classList.add('mobile-metadata-open');

    //show the navigation bar
    document.getElementById('nav-bar').style.display = 'block';
    // Restore each stone's normal color
    d3.selectAll('.runestone').each(function () {
        const group = d3.select(this);

        const isUnknown = group.attr('data-unknown') === 'true';
        group.select('rect').attr(
            'fill',
            isUnknown ? STONE_COLORS.unknown : STONE_COLORS.normal
             );
            });

        // Selected rune
        d3.select(
            `.runestone[data-id="${stone.id}"] rect`)
            .on('click', function (event) {
            event.stopPropagation();
            selectRunestone(stone);
        })
        .attr('fill', STONE_COLORS.selected);
}

function addHouse(svg, width, height) {
    const houseWidth = 18;
    const houseHeight = 22;
    const padding = 22;
    const size = Math.max(houseWidth, houseHeight);

    const x = width - padding - size / 2;
    const y = height - padding - size / 2;

    const group = svg.append('g')
        .attr('class', 'house-marker')
        .attr('transform', `translate(${x}, ${y})`)
        .style('cursor', 'pointer');

    group.append('path')
        .attr('d', `
            M ${-houseWidth / 2},0
            L 0,${-houseHeight / 2}
            L ${houseWidth / 2},0
            L ${houseWidth / 2},${houseHeight / 2}
            L ${-houseWidth / 2},${houseHeight / 2}
            Z
        `)
        .attr('fill', STONE_COLORS.normal);
}