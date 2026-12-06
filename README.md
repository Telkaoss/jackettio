# Jackettio

Selfhosted Stremio addon that resolve streams using Jackett and Debrid. It seamlessly integrates with private trackers.

## Features

- Resolve streams using Jackett and Debrid: Real-Debrid, AllDebrid, Debrid-Link, Premiumize and TorBox (native API, with cache check)
- Optional [StremThru](https://github.com/MunifTanjim/stremthru) instance: cache check for any service, plus EasyDebrid, Offcloud and PikPak
- Public / Private trackers
- Series: every release is checked before being shown (series title, season, episode, season packs, anime absolute numbering), and the episode file is checked inside packs when the file list is known
- TV packs priority
- Sorting
- Qualities filter
- Excludes keywords
- Good performances (caching of requests / search, prepare next episode ...)

## How series results are checked

Indexers often return releases of other seasons or episodes. Jackettio parses each release name and only keeps:

- releases of the requested episode (`S02E02`, `2x02`, `S02E01-E03` ...),
- season packs of the requested season (`S02`, `Season 2`, `S01-S03` ...) and complete series packs,
- anime releases numbered without season (`Show - 92`, `001-190`) when the number matches the absolute episode number.

When the files of a release are known (from the `.torrent` file or from the debrid cache check), the episode file must be inside, otherwise the release is removed. The selected file name is shown in the stream description.

Anime packs are often named after a part, without season number (`JoJo's Bizarre Adventure Diamond is Unbreakable`), with files numbered per part (`JoJo - 18.mkv`). These releases are not hidden:

- with TMDB metadata (`TMDB_ACCESS_TOKEN`), the part name is matched to the season name, so the season is verified;
- the number of files is compared to the number of episodes of each season: a pack with more episodes than the requested season is removed, a pack with exactly the episodes of only this season is verified;
- otherwise the release is shown after the verified ones, with `❔ Season not verified`.

## StremThru

StremThru is **optional** and disabled by default. When enabled in the /configure page, debrid requests go through your StremThru instance. Your debrid API key is sent to this instance: run your own (https://github.com/MunifTanjim/stremthru).

## Automatic installation using cli script (recommended)

The cli script will install, configure, secure and update your addon. **Docker must be installed on your machine for the automatic installation.**

Three automatic installation options are available using cli script:

- 1) **Traefik** (recommended) - 
 You must have a domain configured for this machine, ports 80 and 443 must be opened.
 Your Addon will be available on the address: `https://your_domain`
 You can use [noip](https://www.noip.com) to create a free domain.

- 2) **Localtunnel** - 
 This installation use "[localtunnel](https://localtunnel.me/)" to expose the app on Internet.
 There's no need to configure a domain; you can run it directly on your local machine.
 However, you may encounter limitations imposed by LocalTunnel.
 All requests from the addons will go through LocalTunnel.
 Your Addon will be available on the address like `https://random-id.localtunnel.me`

- 3) **Local** - 
 Install locally without domain. Stremio App must run in same machine to work.
 Your Addon will be available on the address: `http://localhost`


```sh
# Create the directory where you want to store the installation configs
mkdir /home/jackettio && cd /home/jackettio

# Download the cli script
curl -fsSL https://raw.githubusercontent.com/aabramos/jackettio/master/cli.sh -o cli.sh

# Run the install
chmod +x ./cli.sh && ./cli.sh install
```


### cli scripts commands details
```sh
# Install all containers and configure them
./cli.sh install

# Update all containers to the last version
./cli.sh update

# Stop all containers
./cli.sh stop

# Start all containers
./cli.sh start

# Stop and remove all containers.
./cli.sh down

# Reset jackett dashboard password
./cli.sh jackett-password
```

## Manual installation

**You must have a Jackett instance installed for manual installation. Node.js 20.11 or newer is required.**

```sh
# Clone the repo
git clone https://github.com/aabramos/jackettio.git

# Go inside the folder
cd jackettio

# Install dependencies
npm ci

# Run
JACKETT_API_KEY=API_KEY JACKETT_URL=http://localhost:9117 npm start
```

## Manual installation with Docker image

```sh
# Create env file
touch .env

# Add settings to env file, change these settings with yours
# See configuration below
echo "JACKETT_URL=http://localhost:9117" >> .env
echo "JACKETT_API_KEY=key" >> .env

# Create data volume
docker volume create jackettio_data

# Run the container
docker run --env-file .env \
    -v jackettio_data:/data \
    -e DATA_FOLDER=/data \
    --name jackettio \
    -p 4000:4000 \
    -d ghcr.io/aabramos/jackettio:latest
```

## Configuration

Jackettio is designed for selfhosted, whether for personal or public use. As a server owner, effortlessly configure many settings with environment variables.

- **Addon ID** `ADDON_ID` Change the `id` field in stremio manifest
- **Default user settings:** `DEFAULT_*` All default settings available for user configuration on the /configure page are fully customizable
- **Immulatable user settings:** `IMMULATABLE_USER_CONFIG_KEYS` List of user settings that will no longer be accessible for modification or viewing on the /configure page. Example: `maxTorrents,priotizePackTorrents`
- **StremThru:** `DEFAULT_USE_STREMTHRU=true` and `STREMTHRU_URL=http://your-stremthru:8080` to enable StremThru by default
- **Cloudflare:** `TRUST_CF_IP_HEADER=true` only when the addon is behind Cloudflare (the client IP is read from `CF-Connecting-IP`)
- And more ..., see all configurations in [config.js file](src/lib/config.js).

## Development

```sh
npm ci
npm test
```
